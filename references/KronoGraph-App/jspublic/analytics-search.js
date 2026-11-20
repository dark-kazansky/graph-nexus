import gtag from './analytics-gtag.js';

/** The text entry for the previous search. Used for comparing the type of change */
let lastSearch = '';
/** Flag for if the last search input change was considered as the end of a search.
 * Prevents spamming of the search result event and also reporting failures directly after a success */
let lastSearchWasTerminal = false;

export const searchInputElementId = 'keylines-site-search-input';
const siteSearchInput = document.getElementById(searchInputElementId);
if (!siteSearchInput)
  console.error(
    `No search input found. Expected to find element with class ${searchInputElementId}`
  );

/**
  If there are no results, or the user has changed the term, and the input is not blank then log the search term and the tag.
  If there are results, log the search term
*/
export function checkForResults() {
  // TODO get this info programmatically rather than through DOM structure
  const resultCount = document.getElementsByClassName('site-search__result').length;
  const searchTerm = siteSearchInput.value;

  // if term contains the previous search, don't log as the user is still typing
  if (!searchTerm.includes(lastSearch)) {
    logSearchResult({ searchTerm, eval, resultCount, success: false });
  } else {
    lastSearchWasTerminal = false;
  }
  lastSearch = searchTerm;
}

/** Logs the given information to analytics for the result of a search.
Should only be fired when we have decided that a search has reached a conclusion
i.e. user has accepted or rejected the input. If the last input change marked the end
of a search, don't log again until we get a non-terminal search result to stop event spamming. */
export function logSearchResult(info) {
  if (!lastSearchWasTerminal || info.success) {
    lastSearchWasTerminal = true;
    const { searchTerm, resultCount, success, url, tag } = info;
    const filter = getActiveFilter();
    gtag('event', `search-result`, {
      input: searchTerm,
      // eslint-disable-next-line no-undef
      eval: isEval,
      results: resultCount,
      outcome: success ? 'success' : 'failure',
      url: url || 'N/A',
      tag: tag || 'N/A',
      filter: filter,
    });
  }
}

/** Returns the id string of the currently selected filter for the search results */
function getActiveFilter() {
  const activeFilter = document.getElementsByClassName('category-filter_label-active')[0];
  if (!activeFilter) {
    console.error(
      'No Active search filter found. Expected to find element with class category-filter_label-active'
    );
    return 'all';
  }
  return activeFilter.id;
}

export function logSearchError({ searchTerm, errorMessage }) {
  gtag('event', 'search-error', {
    input: searchTerm,
    message: errorMessage,
  });
}
