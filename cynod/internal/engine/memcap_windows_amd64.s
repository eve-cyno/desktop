#include "go_asm.h"
#include "textflag.h"

// stackOverflowVEH is the vectored exception handler of exitOnStackOverflow (memcap_windows.go). Windows calls it with
// the x64 calling convention: CX holds EXCEPTION_POINTERS*, the result goes in AX. It runs no Go code and touches no Go
// state, so it works on a thread that is inside the Go runtime's exit path. For STATUS_STACK_OVERFLOW it calls
// NtTerminateProcess(NtCurrentProcess(), 2), a bare syscall that needs no more stack; for any other exception it
// returns EXCEPTION_CONTINUE_SEARCH and the Go runtime's own handlers run as before.
TEXT ·stackOverflowVEH(SB),NOSPLIT|NOFRAME,$0-0
	MOVQ	0(CX), AX                // EXCEPTION_POINTERS.ExceptionRecord
	MOVL	0(AX), AX                // EXCEPTION_RECORD.ExceptionCode
	CMPL	AX, $const_statusStackOverflow
	JNE	pass
	MOVQ	·ntTerminateProcess(SB), AX
	TESTQ	AX, AX
	JEQ	pass
	SUBQ	$40, SP                  // 32 bytes of shadow space; SP was 8 mod 16 on entry, so it is 16-byte aligned here
	MOVQ	$-1, CX                  // NtCurrentProcess()
	MOVQ	$2, DX                   // exit status 2
	CALL	AX
	ADDQ	$40, SP                  // reached only if NtTerminateProcess failed
pass:
	XORL	AX, AX                   // EXCEPTION_CONTINUE_SEARCH
	RET

// stackOverflowVEHAddr returns the address of stackOverflowVEH itself (ABI0), not of a Go ABI wrapper.
TEXT ·stackOverflowVEHAddr(SB),NOSPLIT,$0-8
	MOVQ	$·stackOverflowVEH(SB), AX
	MOVQ	AX, ret+0(FP)
	RET
