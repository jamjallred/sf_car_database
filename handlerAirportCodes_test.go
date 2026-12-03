package main

import (
	"strings"
	"testing"
)

type codeIn = airportCodeIn

func TestCleanAirportCodes(t *testing.T) {
	got, err := cleanAirportCodes([]codeIn{{" DJT ", " West  Palm Beach ", "fl"}})
	if err != nil || got[0].Code != "DJT" || got[0].City != "West Palm Beach" || got[0].State != "FL" {
		t.Fatalf("got %+v, %v", got, err)
	}
	bad := map[string][]codeIn{
		"no airport codes":  nil,
		"needs a city":      {{"DJT", " ", "FL"}},
		"two-letter state":  {{"DJT", "Miami", "Florida"}},
		"two-letter state ": {{"DJT", "Miami", "F1"}},
		"twice":             {{"DJT", "Miami", "FL"}, {"DJT", "Tampa", "FL"}},
		"no airport code":   {{"", "Miami", "FL"}},
	}
	for want, in := range bad {
		if _, err := cleanAirportCodes(in); err == nil || !strings.Contains(err.Error(), strings.TrimSpace(want)) {
			t.Errorf("%v: err = %v, want %q", in, err, want)
		}
	}
}
