package engine

// newHandlers names the plugin methods explicitly (no init(), no global table): the fit methods, the skill queries,
// solve and the jobs. The bare method names are the wire names; the host's `fit.` prefix is not part of them. Run serves
// them under the request semaphore.
func newHandlers() map[string]handlerFunc {
	return map[string]handlerFunc{
		"info":           handleInfo,
		"parse":          handleParse,
		"render":         handleRender,
		"hash":           handleHash,
		"searchItems":    handleSearchItems,
		"itemInfo":       handleItemInfo,
		"implantSets":    handleImplantSets,
		"implantBonuses": handleImplantBonuses,
		"evaluate":       handleEvaluate,
		"validate":       handleValidate,
		"fromEsi":        handleFromEsi,
		"toEsi":          handleToEsi,
		"requiredSkills": handleRequiredSkills,
		"canUse":         handleCanUse,
		"solve":          handleSolve,
		"jobStart":       handleJobStart,
		"jobStatus":      handleJobStatus,
		"jobPage":        handleJobPage,
		"jobCancel":      handleJobCancel,
	}
}

// newInternalHandlers are the host's own calls: never in FIT_METHODS or the preload, so no plugin
// reaches them. They only read or change the job table, so Run serves them without the request semaphore: the idle
// check and a purge answer while every slot is busy.
func newInternalHandlers() map[string]handlerFunc {
	return map[string]handlerFunc{
		"jobsHeld": handleJobsHeld,
		"jobDrop":  handleJobDrop,
	}
}
