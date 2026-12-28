package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/eve-cyno/desktop/cynod/internal/apperr"
	"github.com/eve-cyno/desktop/cynod/internal/instlock"
	"github.com/eve-cyno/desktop/cynod/internal/vault"
)

func ssoCmd(ctx context.Context, cfg appConfig, args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("usage: sso add|list|refresh|remove")
	}
	// The vault files take one writer: refuse while `cynod serve` (the app) runs on this data directory.
	lk, err := instlock.TryAcquire(cfg.DataDir)
	switch {
	case err == nil:
		defer lk.Release() // after v.Drain below
	case errors.Is(err, instlock.ErrHeld):
		return fmt.Errorf("sso: EVE-Cyno (cynod serve) is running on this data directory; quit it first: %w", err)
	default:
		slog.Warn("instance lock unavailable", "cause", pathFreeCause(err))
	}
	v, err := openVault(cfg)
	if err != nil {
		return err
	}
	defer v.Drain(rotationDrain) // a refresh that Ctrl+C left behind still stores the rotated token
	switch args[0] {
	case "add":
		fs := flag.NewFlagSet("add", flag.ExitOnError)
		count := fs.Int("count", 1, "characters to add")
		ask := fs.Bool("ask-account", false, "before rounds 2..N ask whether the next character is on the same game account")
		prompt := fs.String("prompt", "", `"login" forces a fresh SSO login on every round`)
		_ = fs.Parse(args[1:])
		return ssoAdd(ctx, v, *count, *ask, *prompt)
	case "list":
		ssoList(os.Stdout, v.List())
		return nil
	case "refresh":
		fs := flag.NewFlagSet("refresh", flag.ExitOnError)
		scope := fs.String("scope", "", "comma-separated scopes to narrow to")
		_ = fs.Parse(args[1:])
		id, err := strconv.ParseInt(fs.Arg(0), 10, 64)
		if err != nil {
			return fmt.Errorf("usage: sso refresh [--scope a,b] <character id>")
		}
		var scopes []string
		if *scope != "" {
			scopes = strings.Split(*scope, ",")
		}
		c, err := v.RefreshWithScopes(ctx, id, scopes)
		if err != nil {
			return err
		}
		fmt.Printf("scp=%v exp=%s\n", []string(c.Scopes), c.ExpiresAt.Time.Format(time.RFC3339))
		return nil
	case "remove":
		if len(args) < 2 {
			return fmt.Errorf("usage: sso remove <character id>")
		}
		id, err := strconv.ParseInt(args[1], 10, 64)
		if err != nil {
			return err
		}
		return v.Remove(ctx, id)
	}
	return fmt.Errorf("unknown sso command %q", args[0])
}

func ssoAdd(ctx context.Context, v *vault.Vault, count int, ask bool, prompt string) error {
	in := bufio.NewReader(os.Stdin)
	var times []time.Duration
	for i := 1; i <= count; {
		p := prompt
		if ask && i > 1 {
			fmt.Printf("Round %d of %d. Next character from the same game account? [Y/n] ", i, count)
			if ans, _ := in.ReadString('\n'); strings.EqualFold(strings.TrimSpace(ans), "n") {
				p = "login"
			}
		}
		r, err := v.BeginAdd(nil, p, 0)
		if err != nil {
			return err
		}
		fmt.Printf("Round %d of %d: opening the browser (prompt=%q); the round ends in %s\n", i, count, p, vault.RoundTimeout)
		if err := openBrowser(r.AuthorizeURL); err != nil {
			fmt.Println("  open this URL yourself:", r.AuthorizeURL)
		}
		start := time.Now()
		res, err := v.Wait(ctx, r.ID)
		if err != nil {
			return err
		}
		took := time.Since(start).Round(time.Second)
		times = append(times, took)
		switch {
		case res.Code == "" && res.Duplicate:
			fmt.Printf("  %s is already in the vault (%s). Pick another character; repeating round %d.\n", res.Character.Name, took, i)
		case res.Code == "":
			fmt.Printf("  added %s (%d), %d scopes, in %s\n", res.Character.Name, res.Character.ID, len(res.Character.Scopes), took)
			i++
		case res.Code == apperr.AccessDenied:
			fmt.Printf("  round %d cancelled (%s); skipping this slot\n", i, took)
			i++
		default:
			if res.Message != "" {
				fmt.Printf("  round %d failed: %s (%s) (%s)\n", i, res.Code, res.Message, took)
			} else {
				fmt.Printf("  round %d failed: %s (%s)\n", i, res.Code, took)
			}
			i++
		}
	}
	fmt.Println("round times:", times)
	return nil
}

// ssoList prints the vault for the operator. This command line is the one place a character name is printed.
func ssoList(w io.Writer, list []vault.Character) {
	for _, c := range list {
		fmt.Fprintf(w, "%d\t%s\t%d scopes\trefreshed %s", c.ID, c.Name, len(c.Scopes), c.RefreshedAt.Format(time.RFC3339))
		if c.NeedsReauth {
			fmt.Fprint(w, "\tneedsReauth")
		}
		fmt.Fprintln(w)
	}
}
