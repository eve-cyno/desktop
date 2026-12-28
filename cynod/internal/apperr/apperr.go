// Package apperr carries stable error codes from cynod to the host and the CLI.
package apperr

import (
	"errors"
	"fmt"
)

const (
	PortBusy            = "port_busy"
	AccessDenied        = "access_denied"
	SSOError            = "sso_error"
	Timeout             = "timeout"
	Skipped             = "skipped"
	WrongCharacter      = "wrong_character"
	KeychainUnavailable = "keychain_unavailable"
	SSOUnavailable      = "sso_unavailable"
	VaultCorrupt        = "vault_corrupt"
	InvalidToken        = "invalid_token"
	InvalidGrant        = "invalid_grant"
	UnknownCharacter    = "unknown_character"
	RateLimited         = "rate_limited"
	ScopeMissing        = "scope_missing"
	NotPermitted        = "not_permitted"
	BadParams           = "bad_params"
	Unsupported         = "unsupported"
	Internal            = "internal"
	// TooLarge is a request line over rpc.MaxLineBytes (the line is skipped, the server goes on).
	TooLarge = "too_large"
	// Refused is ESI's refusal of a fitting write (400 or 422); the message is ESI's error text, cut and cleaned.
	Refused = "refused"
	// NotFound is a fitting delete ESI answered 404: the fitting is not among the character's fittings.
	NotFound = "not_found"
	// SentNoAnswer is a fitting write that was sent without a clear answer (a 5xx, a transport error, the deadline or a
	// cancel while it was out, an unreadable answer): the change may have been made. It is never sent again.
	SentNoAnswer = "sent_no_answer"
)

// Error is an error with a code the user interface can act on.
type Error struct {
	Code string
	Msg  string
}

func (e *Error) Error() string { return e.Code + ": " + e.Msg }

// New returns an *Error with a formatted message.
func New(code, format string, a ...any) error {
	return &Error{Code: code, Msg: fmt.Sprintf(format, a...)}
}

// CodeOf returns the code of the first *Error in err's chain, or Internal.
func CodeOf(err error) string {
	var e *Error
	if errors.As(err, &e) {
		return e.Code
	}
	return Internal
}
