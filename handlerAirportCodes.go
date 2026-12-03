package main

import (
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"unicode"

	excelutils "github.com/jamjallred/sf_server_utils"
)

type unmappedCodeJSON struct {
	Code     string `json:"code"` // Chkin Loc Mnem
	Zone     string `json:"zone"` // Rental Zone Desc
	District string `json:"district"`
	Rental   string `json:"rental"`
	Cars     int32  `json:"cars"`
}

// GET /api/airport_codes/unmapped — the airport codes of the cars in
// unmapped_cars that still aren't in the airport code map, most cars first:
// {codes: [{code, zone, district, rental, cars}]}.
func (cfg *apiConfig) handlerUnmappedCodes(w http.ResponseWriter, r *http.Request) {
	rows, err := cfg.dbQueries.ListUnmappedCodes(r.Context())
	if err != nil {
		respondErr(w, r, err, "could not load the unmapped airport codes")
		return
	}
	known, err := excelutils.LoadAirportMap()
	if err != nil {
		respondErr(w, r, err, "could not read the airport code map")
		return
	}
	out := []unmappedCodeJSON{}
	for _, c := range rows {
		if _, ok := known[c.AirportCode]; ok {
			continue // added since; the cars go on the next nationwide sheet
		}
		out = append(out, unmappedCodeJSON{
			Code: c.AirportCode, Zone: c.Zone, District: c.District, Rental: c.Rental, Cars: c.Cars,
		})
	}
	writeJSON(w, http.StatusOK, map[string][]unmappedCodeJSON{"codes": out})
}

// POST /api/airport_codes — JSON {updatedBy, codes: [{code, city, state}]}.
// Saves the codes into Airport_Codes.xlsx (replacing a code that's already
// there) and rebuilds the airport code map → {added, updated}.
func (cfg *apiConfig) handlerSaveAirportCodes(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UpdatedBy string          `json:"updatedBy"`
		Codes     []airportCodeIn `json:"codes"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "expected JSON like {\"codes\": [{\"code\": \"…\", \"city\": \"…\", \"state\": \"…\"}]}")
		return
	}
	codes, err := cleanAirportCodes(req.Codes)
	if err != nil {
		respondErr(w, r, err, "")
		return
	}
	added, updated, err := excelutils.SaveAirportCodes(codes)
	if err != nil {
		respondErr(w, r, err, "could not save the airport codes")
		return
	}
	names := make([]string, len(codes))
	for i, c := range codes {
		names[i] = fmt.Sprintf("%s=%s, %s", c.Code, c.City, c.State)
	}
	log.Printf("airport codes saved by %q: %s", strings.TrimSpace(req.UpdatedBy), strings.Join(names, "; "))
	writeJSON(w, http.StatusOK, map[string]int{"added": added, "updated": updated})
}

// airportCodeIn is one code from the Fix Airport Codes page.
type airportCodeIn struct {
	Code  string `json:"code"`
	City  string `json:"city"`
	State string `json:"state"`
}

// cleanAirportCodes trims each entry and checks it: a code, a city, and a
// two-letter state (upper-cased). A code may only appear once.
func cleanAirportCodes(in []airportCodeIn) ([]excelutils.AirportCode, error) {
	if len(in) == 0 {
		return nil, badRequest("no airport codes to save")
	}
	seen := map[string]bool{}
	out := make([]excelutils.AirportCode, 0, len(in))
	for _, e := range in {
		c := excelutils.AirportCode{
			Code:  strings.TrimSpace(e.Code),
			City:  strings.Join(strings.Fields(e.City), " "),
			State: strings.ToUpper(strings.TrimSpace(e.State)),
		}
		switch {
		case c.Code == "":
			return nil, badRequest("an entry has no airport code")
		case seen[c.Code]:
			return nil, badRequest("airport code %s is in the list twice", c.Code)
		case c.City == "" || len(c.City) > 80:
			return nil, badRequest("airport code %s needs a city", c.Code)
		case len(c.State) != 2 || !unicode.IsLetter(rune(c.State[0])) || !unicode.IsLetter(rune(c.State[1])):
			return nil, badRequest("airport code %s needs a two-letter state, like OK", c.Code)
		}
		seen[c.Code] = true
		out = append(out, c)
	}
	return out, nil
}
