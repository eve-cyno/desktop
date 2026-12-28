package engine

import (
	"encoding/binary"
	"fmt"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"unsafe"
)

var (
	procQueryInformationJobObject = kernel32.NewProc("QueryInformationJobObject")
	procIsProcessInJob            = kernel32.NewProc("IsProcessInJob")
	procK32GetProcessMemoryInfo   = kernel32.NewProc("K32GetProcessMemoryInfo")
	procK32EnumProcessModules     = kernel32.NewProc("K32EnumProcessModules")
	procK32GetModuleInformation   = kernel32.NewProc("K32GetModuleInformation")
	procK32GetModuleBaseNameW     = kernel32.NewProc("K32GetModuleBaseNameW")
	procGetModuleHandleW          = kernel32.NewProc("GetModuleHandleW")
	procCreateToolhelp32Snapshot  = kernel32.NewProc("CreateToolhelp32Snapshot")
	procThread32First             = kernel32.NewProc("Thread32First")
	procThread32Next              = kernel32.NewProc("Thread32Next")
	procOpenThread                = kernel32.NewProc("OpenThread")
	procSuspendThread             = kernel32.NewProc("SuspendThread")
	procResumeThread              = kernel32.NewProc("ResumeThread")
	procGetThreadContext          = kernel32.NewProc("GetThreadContext")
	procReadProcessMemory         = kernel32.NewProc("ReadProcessMemory")
)

// processMemoryCountersEx is PROCESS_MEMORY_COUNTERS_EX (64-bit layout).
type processMemoryCountersEx struct {
	CB, PageFaultCount                                 uint32
	PeakWorkingSetSize, WorkingSetSize                 uintptr
	QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage       uintptr
	QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage uintptr
	PagefileUsage, PeakPagefileUsage, PrivateUsage     uintptr
}

func processMemory(h syscall.Handle) string {
	var pm processMemoryCountersEx
	pm.CB = uint32(unsafe.Sizeof(pm))
	if r, _, err := procK32GetProcessMemoryInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&pm)), uintptr(pm.CB)); r == 0 {
		return "memory info: " + err.Error()
	}
	return fmt.Sprintf("private=%d MiB peakCommit=%d MiB workingSet=%d MiB", pm.PrivateUsage>>20, pm.PeakPagefileUsage>>20,
		pm.WorkingSetSize>>20)
}

// runawayLimit puts the child under the production Job (newMemoryJob) and reports the Job's own view of it.
func runawayLimit(limitBytes int64) (report func() string, err error) {
	job, err := newMemoryJob(limitBytes)
	if err != nil {
		return nil, err
	}
	self, _ := syscall.GetCurrentProcess()
	return func() string {
		var info jobExtendedLimit
		s := ""
		if r, _, err := procQueryInformationJobObject.Call(uintptr(job), jobObjectExtendedLimitInformation,
			uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info), 0); r == 0 {
			s = "job query: " + err.Error()
		} else {
			s = fmt.Sprintf("job flags=%#x processLimit=%d MiB peakProcess=%d MiB peakJob=%d MiB", info.Basic.LimitFlags,
				info.ProcessMemoryLimit>>20, info.PeakProcessMemoryUsed>>20, info.PeakJobMemoryUsed>>20)
		}
		var in int32
		if r, _, err := procIsProcessInJob.Call(uintptr(self), uintptr(job), uintptr(unsafe.Pointer(&in))); r == 0 {
			s += " inJob=? (" + err.Error() + ")"
		} else {
			s += fmt.Sprintf(" inJob=%t", in != 0)
		}
		return s + " " + processMemory(self)
	}, nil
}

type module struct {
	name       string
	base, size uintptr
}

// modules lists the modules of process h; the first one is the executable.
func modules(h syscall.Handle) ([]module, error) {
	var mods [512]uintptr
	var need uint32
	if r, _, err := procK32EnumProcessModules.Call(uintptr(h), uintptr(unsafe.Pointer(&mods[0])), unsafe.Sizeof(mods),
		uintptr(unsafe.Pointer(&need))); r == 0 {
		return nil, err
	}
	var out []module
	for _, m := range mods[:min(int(need)/int(unsafe.Sizeof(mods[0])), len(mods))] {
		var info struct {
			Base       uintptr
			Size       uint32
			EntryPoint uintptr
		}
		if r, _, _ := procK32GetModuleInformation.Call(uintptr(h), m, uintptr(unsafe.Pointer(&info)), unsafe.Sizeof(info)); r == 0 {
			continue
		}
		var name [260]uint16
		procK32GetModuleBaseNameW.Call(uintptr(h), m, uintptr(unsafe.Pointer(&name[0])), uintptr(len(name)))
		out = append(out, module{syscall.UTF16ToString(name[:]), info.Base, uintptr(info.Size)})
	}
	return out, nil
}

// symbolizer names an address of the child: a Go function (the child is this same test binary, so an address in its
// image maps to ours by the image bases) or module+offset.
type symbolizer struct {
	mods     []module
	selfBase uintptr
}

func (s symbolizer) name(pc uint64) (string, bool) {
	for i, m := range s.mods {
		if uintptr(pc) < m.base || uintptr(pc) >= m.base+m.size {
			continue
		}
		if i == 0 {
			p := uintptr(pc) - m.base + s.selfBase
			if f := runtime.FuncForPC(p); f != nil {
				file, line := f.FileLine(p)
				return fmt.Sprintf("%s (%s:%d)", f.Name(), file, line), true
			}
		}
		return fmt.Sprintf("%s+%#x", m.name, uintptr(pc)-m.base), true
	}
	return "", false
}

type threadEntry32 struct {
	Size, Usage, ThreadID, OwnerProcessID uint32
	BasePri, DeltaPri                     int32
	Flags                                 uint32
}

// runawayDump logs the child's memory and, for each of its threads, the PC and every word on the top 32 KiB of its
// stack that points into a module (a heuristic call stack: live return addresses plus some stale ones), symbolized.
func runawayDump(t *testing.T, pid int) {
	const processQueryInformation, processVMRead = 0x0400, 0x0010
	h, err := syscall.OpenProcess(processQueryInformation|processVMRead, false, uint32(pid))
	if err != nil {
		t.Logf("dump: open process: %v", err)
		return
	}
	defer syscall.CloseHandle(h)
	t.Logf("dump: child %s", processMemory(h))
	mods, err := modules(h)
	if err != nil || len(mods) == 0 {
		t.Logf("dump: modules: %v", err)
		return
	}
	self, _, _ := procGetModuleHandleW.Call(0)
	sym := symbolizer{mods, self}
	relatedProcesses(t, uint32(pid))
	const th32csSnapThread = 0x4
	snap, _, err := procCreateToolhelp32Snapshot.Call(th32csSnapThread, 0)
	if syscall.Handle(snap) == syscall.InvalidHandle {
		t.Logf("dump: thread snapshot: %v", err)
		return
	}
	defer syscall.CloseHandle(syscall.Handle(snap))
	te := threadEntry32{Size: uint32(unsafe.Sizeof(threadEntry32{}))}
	for r, _, _ := procThread32First.Call(snap, uintptr(unsafe.Pointer(&te))); r != 0; r, _, _ = procThread32Next.Call(snap, uintptr(unsafe.Pointer(&te))) {
		if te.OwnerProcessID == uint32(pid) {
			dumpThread(t, h, te.ThreadID, sym)
		}
	}
}

func dumpThread(t *testing.T, process syscall.Handle, tid uint32, sym symbolizer) {
	const threadSuspendResume, threadGetContext, threadQueryInformation = 0x0002, 0x0008, 0x0040
	th, _, err := procOpenThread.Call(threadSuspendResume|threadGetContext|threadQueryInformation, 0, uintptr(tid))
	if th == 0 {
		t.Logf("dump: thread %d: open: %v", tid, err)
		return
	}
	defer syscall.CloseHandle(syscall.Handle(th))
	procSuspendThread.Call(th)
	pc, sp, err := threadPCSP(th)
	procResumeThread.Call(th)
	if err != nil {
		t.Logf("dump: thread %d: context: %v", tid, err)
		return
	}
	where, _ := sym.name(pc)
	t.Logf("dump: thread %d pc=%#x %s sp=%#x", tid, pc, where, sp)
	var page [4096]byte
	hits := 0
	for addr := sp; addr < sp+32<<10 && hits < 40; {
		want := 4096 - addr%4096 // one page at a time: a read across an unreadable page fails whole
		var n uintptr
		r, _, _ := procReadProcessMemory.Call(uintptr(process), uintptr(addr), uintptr(unsafe.Pointer(&page[0])),
			uintptr(want), uintptr(unsafe.Pointer(&n)))
		if r == 0 && n == 0 {
			break
		}
		for i := 0; i+8 <= int(n) && hits < 40; i += 8 {
			if s, ok := sym.name(binary.LittleEndian.Uint64(page[i:])); ok {
				t.Logf("dump: thread %d   sp+%#05x %s", tid, addr-sp+uint64(i), s)
				hits++
			}
		}
		addr += want
	}
}

// relatedProcesses logs the child's own children and any Windows Error Reporting process: a fault reported through WER
// keeps the faulting process alive until WerFault is done with it.
func relatedProcesses(t *testing.T, pid uint32) {
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		t.Logf("dump: process snapshot: %v", err)
		return
	}
	defer syscall.CloseHandle(snap)
	pe := syscall.ProcessEntry32{Size: uint32(unsafe.Sizeof(syscall.ProcessEntry32{}))}
	found := 0
	for err = syscall.Process32First(snap, &pe); err == nil; err = syscall.Process32Next(snap, &pe) {
		name := syscall.UTF16ToString(pe.ExeFile[:])
		if pe.ParentProcessID == pid || strings.HasPrefix(strings.ToLower(name), "wer") {
			t.Logf("dump: process %d %s parent=%d threads=%d", pe.ProcessID, name, pe.ParentProcessID, pe.Threads)
			found++
		}
	}
	t.Logf("dump: %d child or WER processes", found)
}
