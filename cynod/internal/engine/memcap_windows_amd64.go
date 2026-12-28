package engine

// stackOverflowVEH is called by Windows only, never from Go (memcap_windows_amd64.s).
func stackOverflowVEH()

// stackOverflowVEHAddr is the address of stackOverflowVEH for AddVectoredExceptionHandler.
func stackOverflowVEHAddr() uintptr
