package main

import (
	"context"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jamjallred/sf_car_database/internal/database"
)

type carJSON struct {
	State     string            `json:"state"`
	City      string            `json:"city"`
	Year      string            `json:"year"`
	Make      string            `json:"make"`
	Model     string            `json:"model"`
	Trim      string            `json:"trim"`
	Drive     string            `json:"drive"`
	VIN       string            `json:"vin"`
	Color     string            `json:"color"`
	Miles     int32             `json:"miles"`
	Price     int32             `json:"price"`
	MSRP      int32             `json:"msrp"`
	UpdatedAt *time.Time        `json:"updatedAt,omitempty"`
	Wave      *waveJSON         `json:"wave"`     // 2nd Wave tick, or null
	Dibs      []dibJSON         `json:"dibs"`     // oldest first
	Notes     map[string]string `json:"notes"`    // person → note
	InLatest  bool              `json:"inLatest"` // on the most recent nationwide sheet
}

type importJSON struct {
	ID   int64     `json:"id"`
	At   time.Time `json:"at"`
	Cars int32     `json:"cars"`
}

type carsPage struct {
	Cars      []carJSON `json:"cars"`
	Total     int64     `json:"total"`
	Limit     int32     `json:"limit"`
	Offset    int32     `json:"offset"`
	DibsNames []string  `json:"dibsNames"`
	WaveName  string    `json:"waveName"`
	// The most recent nationwide sheet saved, and the batches shown (see
	// handlerBatches; null means every car).
	Latest  *importJSON `json:"latest,omitempty"`
	Batches []int64     `json:"batches"`
	// Pasted VINs that aren't in the cars table at all, and those that are but
	// belong to batches not shown (only set when vins is).
	NotFound    []string `json:"notFound,omitempty"`
	NotSelected []string `json:"notSelected,omitempty"`
}

// GET /api/cars?q=&state=OK&state=TX&city=OK|Tulsa&vins=A,B&batch=15&batch=11&limit=50&offset=0
//
// q matches VIN, make, model or city (case-insensitive substring). vins is an
// exact VIN list separated by commas, semicolons or whitespace. state and
// city may repeat (any of them matches); a city is "ST|City". A q containing
// commas is treated as vins. limit=all returns every matching car.
//
// Only the cars of the batches asked for are returned, searches included (see
// selectedBatches: the latest sheet's by default, scope=all for every car).
//
// marked=1 keeps only the cars that have a dibs, a 2nd Wave tick or a note;
// it combines with the other filters.
func (cfg *apiConfig) handlerSearchCars(w http.ResponseWriter, r *http.Request) {
	qs := r.URL.Query()

	search := strings.TrimSpace(qs.Get("q"))
	vinList := qs.Get("vins")
	if strings.Contains(search, ",") {
		vinList, search = search, ""
	}
	vins := splitVINs(vinList)

	limit := clampInt(qs.Get("limit"), 50, 1, 500)
	if qs.Get("limit") == "all" {
		limit = math.MaxInt32
	}
	offset := clampInt(qs.Get("offset"), 0, 0, 1<<30)

	ctx := r.Context()
	latest, err := cfg.latestImport(ctx)
	if err != nil {
		respondErr(w, r, err, "could not load inventory")
		return
	}
	marked := qs.Get("marked") == "1"
	batches := selectedBatches(qs, latest)

	filter := database.CountCarsParams{
		Search:    optional(search),
		States:    cleanList(qs["state"]),
		Places:    cleanList(qs["city"]), // "ST|City"
		Vins:      vins,                  // nil means "no VIN filter"
		ImportIds: batches,
		Marked:    marked,
	}

	total, err := cfg.dbQueries.CountCars(ctx, filter)
	if err != nil {
		respondErr(w, r, err, "could not load inventory")
		return
	}
	cars, err := cfg.dbQueries.SearchCars(ctx, database.SearchCarsParams{
		Search:    filter.Search,
		States:    filter.States,
		Places:    filter.Places,
		Vins:      filter.Vins,
		ImportIds: filter.ImportIds,
		Marked:    filter.Marked,
		Lim:       limit,
		Off:       offset,
	})
	if err != nil {
		respondErr(w, r, err, "could not load inventory")
		return
	}

	pageVINs := make([]string, len(cars))
	for i, c := range cars {
		pageVINs[i] = c.Vin
	}
	dibs, err := cfg.dibsFor(ctx, cfg.dbQueries, pageVINs)
	if err != nil {
		respondErr(w, r, err, "could not load dibs")
		return
	}
	notes, err := notesFor(ctx, cfg.dbQueries, pageVINs)
	if err != nil {
		respondErr(w, r, err, "could not load notes")
		return
	}
	waves, err := waveFor(ctx, cfg.dbQueries, pageVINs)
	if err != nil {
		respondErr(w, r, err, "could not load 2nd Wave ticks")
		return
	}

	page := carsPage{
		Cars: make([]carJSON, 0, len(cars)), Total: total, Limit: limit, Offset: offset,
		DibsNames: dibsNames, WaveName: waveName, Latest: latest, Batches: batches,
	}
	if len(vins) > 0 {
		existing, err := cfg.dbQueries.VinBatches(ctx, vins)
		if err != nil {
			respondErr(w, r, err, "could not load inventory")
			return
		}
		batchOf := make(map[string]*int64, len(existing))
		for _, e := range existing {
			batchOf[e.Vin] = e.LastImportID
		}
		for _, v := range vins {
			if b, ok := batchOf[v]; !ok {
				page.NotFound = append(page.NotFound, v)
			} else if !inBatches(b, batches) {
				page.NotSelected = append(page.NotSelected, v)
			}
		}
	}
	for _, c := range cars {
		cj := toCarJSON(c, dibs[c.Vin], notes[c.Vin], latest)
		cj.Wave = waves[c.Vin]
		page.Cars = append(page.Cars, cj)
	}
	writeJSON(w, http.StatusOK, page)
}

// toCarJSON converts a car row, with its dibs and notes, for the page.
func toCarJSON(c database.Car, dibs []dibJSON, notes map[string]string, latest *importJSON) carJSON {
	cj := carJSON{
		State: c.State, City: c.City, Year: c.Year, Make: c.Make, Model: c.Model,
		Trim: c.Trim, Drive: c.Drive, VIN: c.Vin, Color: c.Color,
		Miles: c.Miles, Price: c.Price, MSRP: c.Msrp,
		Dibs: dibs, Notes: notes,
		InLatest: latest != nil && c.LastImportID != nil && *c.LastImportID == latest.ID,
	}
	if cj.Dibs == nil {
		cj.Dibs = []dibJSON{}
	}
	if cj.Notes == nil {
		cj.Notes = map[string]string{}
	}
	if c.Timestamp.Valid {
		t := c.Timestamp.Time
		cj.UpdatedAt = &t
	}
	return cj
}

// latestImport returns the most recent nationwide import, or nil if there's none.
func (cfg *apiConfig) latestImport(ctx context.Context) (*importJSON, error) {
	li, err := cfg.dbQueries.LatestImport(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &importJSON{ID: li.ID, At: li.CreatedAt.Time, Cars: li.Cars}, nil
}

// GET /api/cars/states — distinct states for the filter dropdown.
func (cfg *apiConfig) handlerListStates(w http.ResponseWriter, r *http.Request) {
	states, err := cfg.dbQueries.ListStates(r.Context())
	if err != nil {
		respondErr(w, r, err, "could not load states")
		return
	}
	if states == nil {
		states = []string{}
	}
	writeJSON(w, http.StatusOK, map[string][]string{"states": states})
}

// GET /api/cars/cities — every city with cars, with its state, for the
// city filter: {cities: [{state, city}]}, ordered by city then state.
func (cfg *apiConfig) handlerListCities(w http.ResponseWriter, r *http.Request) {
	rows, err := cfg.dbQueries.ListCities(r.Context())
	if err != nil {
		respondErr(w, r, err, "could not load cities")
		return
	}
	type place struct {
		State string `json:"state"`
		City  string `json:"city"`
	}
	out := make([]place, len(rows))
	for i, p := range rows {
		out[i] = place{p.State, p.City}
	}
	writeJSON(w, http.StatusOK, map[string][]place{"cities": out})
}

// cleanList trims repeated query values and drops blanks and duplicates. An
// empty result is nil, meaning "no filter".
func cleanList(vals []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, v := range vals {
		if v = strings.TrimSpace(v); v != "" && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

// splitVINs splits a pasted VIN list on commas, semicolons and whitespace,
// upper-cases each VIN and drops duplicates, keeping the pasted order.
func splitVINs(raw string) []string {
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || unicode.IsSpace(r)
	})
	var vins []string
	seen := make(map[string]bool, len(fields))
	for _, v := range fields {
		v = strings.ToUpper(strings.Trim(v, `"'`))
		if v != "" && !seen[v] {
			seen[v] = true
			vins = append(vins, v)
		}
	}
	return vins
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func clampInt(raw string, def, lo, hi int32) int32 {
	n, err := strconv.ParseInt(raw, 10, 32)
	if err != nil {
		return def
	}
	return max(lo, min(hi, int32(n)))
}
