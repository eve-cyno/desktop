//go:build !(js && wasm)

package main

import (
	"fmt"
	"os"
)

// main keeps go vet, go build and go test ./... green on every platform; the program only works as a WebAssembly module.
func main() {
	fmt.Fprintln(os.Stderr, "dogmawasm: build with GOOS=js GOARCH=wasm")
	os.Exit(2)
}
