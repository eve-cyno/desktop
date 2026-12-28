package engine

import (
	"fmt"
	"log/slog"
	"sync"
	"syscall"
	"unsafe"
)

// The Job object calls go through the standard syscall package, not golang.org/x/sys/windows: that package imports net,
// and the engine must not depend on net (imports_test.go lists the closure for GOOS=windows too). kernel32.dll is a
// KnownDLL, so LoadLibrary always maps the system copy (no search-path planting).
var (
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procCreateJobObjectW         = kernel32.NewProc("CreateJobObjectW")
	procSetInformationJobObject  = kernel32.NewProc("SetInformationJobObject")
	procAssignProcessToJobObject = kernel32.NewProc("AssignProcessToJobObject")

	procAddVectoredExceptionHandler = kernel32.NewProc("AddVectoredExceptionHandler")
	procNtTerminateProcess          = syscall.NewLazyDLL("ntdll.dll").NewProc("NtTerminateProcess") // a KnownDLL too
)

const (
	jobObjectLimitProcessMemory       = 0x00000100 // JOB_OBJECT_LIMIT_PROCESS_MEMORY
	jobObjectExtendedLimitInformation = 9          // JobObjectExtendedLimitInformation
)

// jobBasicLimit is JOBOBJECT_BASIC_LIMIT_INFORMATION, jobExtendedLimit JOBOBJECT_EXTENDED_LIMIT_INFORMATION (64-bit
// layout, as in golang.org/x/sys/windows for amd64 and arm64; the app ships no 32-bit Windows build).
type jobBasicLimit struct {
	PerProcessUserTimeLimit int64
	PerJobUserTimeLimit     int64
	LimitFlags              uint32
	MinimumWorkingSetSize   uintptr
	MaximumWorkingSetSize   uintptr
	ActiveProcessLimit      uint32
	Affinity                uintptr
	PriorityClass           uint32
	SchedulingClass         uint32
}

type jobExtendedLimit struct {
	Basic                 jobBasicLimit
	IoInfo                [6]uint64 // IO_COUNTERS
	ProcessMemoryLimit    uintptr
	JobMemoryLimit        uintptr
	PeakProcessMemoryUsed uintptr
	PeakJobMemoryUsed     uintptr
}

// sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION) is 144 on 64-bit Windows; either line fails to compile otherwise.
var (
	_ [unsafe.Sizeof(jobExtendedLimit{}) - 144]byte
	_ [144 - unsafe.Sizeof(jobExtendedLimit{})]byte
)

// platformLimit puts the process in a Job object whose per-process memory limit is limitBytes (layer 3
// of the memory cap; limitBytes is jobLimitBytes of the cap). A failure is logged and ignored: the watchdog still runs. The job
// handle stays open until release, but the process stays in the job for the rest of its life: Windows has no way out of
// a job. That is fine for `cynod engine`, which ends after Run, and it is why an in-process test passes its own limit.
func platformLimit(limitBytes int64) (release func()) {
	job, err := newMemoryJob(limitBytes)
	if err != nil {
		slog.Warn("engine: memory limit job", "err", err)
		return func() {}
	}
	return func() { _ = syscall.CloseHandle(job) }
}

// newMemoryJob creates the Job object of platformLimit, sets its per-process memory limit and puts this process in it.
// On success the caller owns the handle; on failure no handle is left open. The re-exec test child calls it directly so
// it can query the Job it runs under. It first installs the stack-overflow handler (exitOnStackOverflow), without which
// a runaway stopped by the Job hangs instead of exiting.
func newMemoryJob(limitBytes int64) (syscall.Handle, error) {
	if err := exitOnStackOverflow(); err != nil {
		slog.Warn("engine: stack overflow handler", "err", err)
	}
	r, _, err := procCreateJobObjectW.Call(0, 0)
	if r == 0 {
		return 0, fmt.Errorf("create job object: %w", err)
	}
	job := syscall.Handle(r)
	var info jobExtendedLimit
	info.Basic.LimitFlags = jobObjectLimitProcessMemory
	info.ProcessMemoryLimit = uintptr(limitBytes)
	r, _, err = procSetInformationJobObject.Call(uintptr(job), jobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info))
	if r == 0 {
		_ = syscall.CloseHandle(job)
		return 0, fmt.Errorf("set job memory limit: %w", err)
	}
	self, _ := syscall.GetCurrentProcess()
	if r, _, err = procAssignProcessToJobObject.Call(uintptr(job), uintptr(self)); r == 0 {
		_ = syscall.CloseHandle(job)
		return 0, fmt.Errorf("assign process to job: %w", err)
	}
	return job, nil
}

// statusStackOverflow is STATUS_STACK_OVERFLOW (memcap_windows_amd64.s compares the exception code with it).
const statusStackOverflow = 0xC00000FD

// ntTerminateProcess is the address of ntdll's NtTerminateProcess, read by stackOverflowVEH; 0 until
// exitOnStackOverflow has run.
var ntTerminateProcess uintptr

var (
	stackOverflowOnce sync.Once
	stackOverflowErr  error
)

// exitOnStackOverflow installs, once, a first vectored exception handler that ends the process with exit 2 on
// STATUS_STACK_OVERFLOW (amd64 only, a no-op elsewhere). Why: when the Go heap's commit fails at the Job limit,
// the runtime prints "fatal error: out of memory" and calls exit(2), which takes the runtime's suspendLock and calls
// ExitProcess. ExitProcess needs more stack on that thread; the stack cannot grow because its pages count against the
// same exhausted commit limit, so ExitProcess raises STATUS_STACK_OVERFLOW (it has already ended every other thread).
// The runtime's handler then prints the exception and calls exit(2) again, which waits forever for the suspendLock its
// own thread holds: the process never ends (measured on Windows, Go 1.27.1, 3 of 3 runs). The handler runs before the
// runtime's and calls NtTerminateProcess, which needs no further stack. The runtime never recovers from a stack overflow
// (it is not a Go exception), so the only change is how the process dies: with exit 2 at once, as the runtime meant to,
// without the second traceback.
func exitOnStackOverflow() error {
	stackOverflowOnce.Do(func() {
		h := stackOverflowVEHAddr()
		if h == 0 {
			return
		}
		if err := procNtTerminateProcess.Find(); err != nil {
			stackOverflowErr = fmt.Errorf("find NtTerminateProcess: %w", err)
			return
		}
		ntTerminateProcess = procNtTerminateProcess.Addr()
		if r, _, err := procAddVectoredExceptionHandler.Call(1, h); r == 0 {
			stackOverflowErr = fmt.Errorf("add vectored exception handler: %w", err)
		}
	})
	return stackOverflowErr
}
