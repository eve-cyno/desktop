// gospans reads a JSON array of Go sources on stdin and prints, for each, where its comments and its string and rune literals are, as go/scanner
// sees them: [[start, end, isComment], ...] in UTF-16 units (the offsets of a JavaScript string). A source it cannot scan gives an error instead.
// One process answers for all files: scripts/lib/comments.mjs starts it with `go run`.
package main

import (
	"encoding/json"
	"fmt"
	"go/scanner"
	"go/token"
	"os"
	"unicode/utf8"
)

type answer struct {
	Spans [][3]int `json:"spans"`
	Error string   `json:"error,omitempty"`
}

func scan(src string) answer {
	out := answer{Spans: [][3]int{}}
	// go/scanner takes carriage returns out of comments and raw strings, so their length would not tell where they end.
	for i := 0; i < len(src); i++ {
		if src[i] == '\r' {
			out.Error = "a carriage return"
			return out
		}
	}
	units := make([]int, len(src)+1) // byte offset -> UTF-16 offset
	n := 0
	for i := 0; i < len(src); {
		r, size := utf8.DecodeRuneInString(src[i:])
		for j := 0; j < size; j++ {
			units[i+j] = n
		}
		i += size
		n++
		if r > 0xffff {
			n++
		}
	}
	units[len(src)] = n
	fset := token.NewFileSet()
	file := fset.AddFile("", fset.Base(), len(src))
	var s scanner.Scanner
	s.Init(file, []byte(src), func(pos token.Position, msg string) {
		if out.Error == "" {
			out.Error = fmt.Sprintf("line %d: %s", pos.Line, msg)
		}
	}, scanner.ScanComments)
	for {
		pos, tok, lit := s.Scan()
		if tok == token.EOF {
			return out
		}
		if tok != token.COMMENT && tok != token.STRING && tok != token.CHAR {
			continue
		}
		start, comment := file.Offset(pos), 0
		if tok == token.COMMENT {
			comment = 1
		}
		out.Spans = append(out.Spans, [3]int{units[start], units[start+len(lit)], comment})
	}
}

func main() {
	var in []string
	if err := json.NewDecoder(os.Stdin).Decode(&in); err != nil {
		fmt.Fprintln(os.Stderr, "gospans:", err)
		os.Exit(1)
	}
	out := make([]answer, len(in))
	for i, src := range in {
		out[i] = scan(src)
	}
	if err := json.NewEncoder(os.Stdout).Encode(out); err != nil {
		fmt.Fprintln(os.Stderr, "gospans:", err)
		os.Exit(1)
	}
}
