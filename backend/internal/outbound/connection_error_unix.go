//go:build !windows

package outbound

import (
	"errors"
	"syscall"
)

func IsConnectionRefused(err error) bool {
	return errors.Is(err, syscall.ECONNREFUSED)
}

// IsConnectionInterrupted recognizes native socket errors through HTTP wrappers.
func IsConnectionInterrupted(err error) bool {
	return errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.ECONNABORTED) || errors.Is(err, syscall.EPIPE)
}
