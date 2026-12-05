# v1.8 candidate — intent preservation and review

This draft is not approved for release. It keeps the v1.7.2 storage access, credential handling, consent, provider transport and publication workflow unchanged.

- The optional Auto mode uses a local task classifier. Existing explicit General and other manual choices remain unchanged. It selects guidance only, not a provider, a framework, an action or permission. Offline templates do not implement model-specific mode instructions.
- Framework coverage remains its own advisory score. The separate intent check counts potential omissions and additions in explicit lexical markers: literals, quantities, format names and restriction/requirement phrases. It is bounded and does not prove semantic equivalence; paraphrases can be flagged and contradictions may escape detection. No extracted values are returned in the metadata. The score is unavailable for a partial scan or when no markers are found.
- Variant selection prioritizes retaining detected markers when comparable; a quality retry cannot win by dropping more markers. Neither the advisory check nor the classifier creates a new network request. Existing consent and secret handling remain in force.
- Popup Compare summarizes potentially consequential differences alongside the existing line diff. Popup and in-page result chips recalculate warnings from the current text, including variants and manual edits.
- Regression acceptance: run the complete CI workflow on the draft head, including Chrome minimum/current, storage isolation, package validation and new intent tests. Check manual mode persistence and UI text. Do not merge or publish without release approval.
