package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestEngineCmdUsageErrorsExit64(t *testing.T) {
	for _, args := range [][]string{{"--bogus"}, {"--mem-cap-mb=abc"}, {"--mem-cap-mb=-5"}, {"extra"}, {"--mem-cap-mb"}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			var out, errOut bytes.Buffer
			code := engineCmd(t.Context(), args, strings.NewReader(""), &out, &errOut)
			require.Equal(t, 64, code)
			require.Empty(t, out.String(), "nothing on stdout: it is the protocol channel")
			require.NotEmpty(t, errOut.String())
		})
	}
}

func TestEngineCmdStdinEOFExits0AfterReady(t *testing.T) {
	var out, errOut bytes.Buffer
	done := make(chan int, 1)
	go func() {
		done <- engineCmd(t.Context(), []string{"--mem-cap-mb=1024"}, strings.NewReader(""), &out, &errOut)
	}()
	select {
	case code := <-done:
		require.Equal(t, 0, code, errOut.String())
	case <-time.After(60 * time.Second):
		t.Fatal("engine did not stop on stdin EOF")
	}
	first, _, _ := strings.Cut(out.String(), "\n")
	var ev struct {
		Event string `json:"event"`
		Data  struct {
			Protocol int `json:"protocol"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal([]byte(first), &ev), out.String())
	require.Equal(t, "engine.ready", ev.Event)
	require.Equal(t, 1, ev.Data.Protocol)
}

// A signal reaches the command as a cancelled context while stdin stays open.
func TestEngineCmdSignalExits0(t *testing.T) {
	pr, pw := io.Pipe()
	defer pw.Close()
	ctx, cancel := context.WithCancel(t.Context())
	var out lockedBuf
	done := make(chan int, 1)
	go func() { done <- engineCmd(ctx, nil, pr, &out, io.Discard) }()
	deadline := time.Now().Add(60 * time.Second)
	for !strings.Contains(out.String(), "engine.ready") {
		select {
		case code := <-done:
			t.Fatalf("engine ended with %d before it was ready", code)
		default:
		}
		require.True(t, time.Now().Before(deadline), "no ready event")
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	select {
	case code := <-done:
		require.Equal(t, 0, code)
	case <-time.After(10 * time.Second):
		t.Fatal("engine did not stop on the signal")
	}
}

// A second signal during a stuck shutdown ends the engine with 0, like serve (the host's quit sends its own).
// main wires signalExitCode into signalContext; the signal path itself is covered by TestServeSignalExitZero.
func TestSecondSignalExitCode(t *testing.T) {
	require.Equal(t, 0, signalExitCode("serve"))
	require.Equal(t, 0, signalExitCode("engine"))
	require.Equal(t, 130, signalExitCode("sso"))
	require.Equal(t, 130, signalExitCode("logs"))
}
