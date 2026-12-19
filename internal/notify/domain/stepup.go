package domain

import "errors"

// ErrStepUpRequired is returned for an action that needs a recent strong
// sign-in (OPEN_QUESTIONS Q45 45.8: a secret roll, deleting an endpoint, a
// bulk resend). Step-up is not built yet (Q40), so outside TEST these
// actions are refused.
var ErrStepUpRequired = errors.New("step-up authentication required")

// CheckStepUp allows a step-up action in TEST only, until step-up exists.
func CheckStepUp(environment string) error {
	if environment != "TEST" {
		return ErrStepUpRequired
	}
	return nil
}
