package main

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// A batch is the cars whose latest nationwide import is one particular
// import: the cars on that sheet that weren't on any later one. The newest
// import's batch is every car on the latest sheet. Imports that are nobody's
// latest (the same sheet saved again) have no batch.
type batchJSON struct {
	ID     int64     `json:"id"`
	At     time.Time `json:"at"`
	Cars   int32     `json:"cars"`
	Latest bool      `json:"latest"` // the most recent nationwide sheet
}

// GET /api/batches — every batch, newest first: {batches: [{id, at, cars, latest}]}.
func (cfg *apiConfig) handlerBatches(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	latest, err := cfg.latestImport(ctx)
	if err != nil {
		respondErr(w, r, err, "could not load the nationwide sheets")
		return
	}
	rows, err := cfg.dbQueries.ListBatches(ctx)
	if err != nil {
		respondErr(w, r, err, "could not load the nationwide sheets")
		return
	}
	out := make([]batchJSON, len(rows))
	for i, b := range rows {
		out[i] = batchJSON{ID: b.ID, At: b.CreatedAt.Time, Cars: b.Cars, Latest: latest != nil && b.ID == latest.ID}
	}
	writeJSON(w, http.StatusOK, map[string][]batchJSON{"batches": out})
}

// selectedBatches reads the batches asked for: batch=ID (repeated, or comma
// separated) picks those; without it, scope=all means every car, and anything
// else means the latest sheet's batch. nil means every car, which is also what
// you get before the first import. IDs that aren't numbers are ignored, so
// batch=x matches nothing.
func selectedBatches(qs url.Values, latest *importJSON) []int64 {
	if latest == nil {
		return nil
	}
	if raw, ok := qs["batch"]; ok {
		ids := []int64{}
		for _, v := range raw {
			for _, f := range strings.Split(v, ",") {
				if id, err := strconv.ParseInt(strings.TrimSpace(f), 10, 64); err == nil {
					ids = append(ids, id)
				}
			}
		}
		return ids
	}
	if qs.Get("scope") == "all" {
		return nil
	}
	return []int64{latest.ID}
}

// inBatches reports whether a car's batch is one of ids (nil: every car is).
func inBatches(batch *int64, ids []int64) bool {
	if ids == nil {
		return true
	}
	if batch == nil {
		return false
	}
	for _, id := range ids {
		if id == *batch {
			return true
		}
	}
	return false
}
