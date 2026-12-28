//go:build !linux || !mail_drop

package main

func runDrop(_ []string) (bool, int) { return false, 0 }
