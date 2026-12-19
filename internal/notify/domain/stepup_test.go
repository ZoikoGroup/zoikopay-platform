package domain

import (
	"errors"
	"testing"
)

func TestCheckStepUpRefusedOutsideTEST(t *testing.T) {
	if err := CheckStepUp("TEST"); err != nil {
		t.Errorf("TEST: %v", err)
	}
	for _, env := range []string{"LIVE", "", "test"} {
		if err := CheckStepUp(env); !errors.Is(err, ErrStepUpRequired) {
			t.Errorf("%q: %v; want ErrStepUpRequired", env, err)
		}
	}
}
