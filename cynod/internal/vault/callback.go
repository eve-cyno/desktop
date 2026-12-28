package vault

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
)

// ListenCallback binds the registered loopback redirect on 127.0.0.1 and ::1 before any browser opens, so a busy
// port is reported up front instead of after the user has signed in.
func ListenCallback(port int, h http.Handler) (*Listener, error) {
	var lns []net.Listener
	for _, host := range []string{"127.0.0.1", "::1"} {
		ln, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
		if err != nil {
			if host == "::1" && !addrInUse(err) {
				continue // no IPv6 loopback on this machine
			}
			for _, l := range lns {
				_ = l.Close()
			}
			if addrInUse(err) {
				return nil, apperr.New(apperr.PortBusy, "port %d is in use; close the other program or EVE-Cyno window that uses it", port)
			}
			return nil, err
		}
		lns = append(lns, ln)
	}
	srv := &http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second}
	for _, ln := range lns {
		go func() { _ = srv.Serve(ln) }()
	}
	return &Listener{srv: srv, lns: lns}, nil
}

// Listener is the bound callback server.
type Listener struct {
	srv *http.Server
	lns []net.Listener
}

// stop closes the sockets at once, so a dial fails and the port can be bound again when it returns.
func (l *Listener) stop() {
	for _, ln := range l.lns {
		_ = ln.Close()
	}
}

// drain lets a request in flight (the one that ended the round is still answering its browser tab) finish for a few seconds.
func (l *Listener) drain() {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if l.srv.Shutdown(ctx) != nil {
			_ = l.srv.Close()
		}
	}()
}

func addrInUse(err error) bool {
	return errors.Is(err, syscall.EADDRINUSE) || strings.Contains(err.Error(), "address already in use") ||
		strings.Contains(err.Error(), "Only one usage of each socket address")
}
