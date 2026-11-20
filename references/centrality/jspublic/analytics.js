import gtag from './analytics-gtag.js';
import {
  checkForResults,
  logSearchError,
  logSearchResult,
  searchInputElementId,
} from './analytics-search.js';

function handleDownloadClick(event) {
  gtag('event', `page: ${window.location.pathname}`, {
    event_category: `download`,
    event_label: `download: v${event.target.dataset.version}`,
  });
}

function logDownloadOnClick(element) {
  // log when user clicks a download button
  element.addEventListener('click', handleDownloadClick, { capture: true, passive: true });
}

function addDownloadTracking() {
  // TODO this isn't very intuitive. A class may be clearer
  Array.from(document.querySelectorAll('[data-version]')).forEach(logDownloadOnClick);
}

function setupAnalytics() {
  gtag('js', new Date());

  // Send events to the Google Analytics 4 property.
  gtag('config', 'G-RG30658Z3W');

  window.addEventListener('DOMContentLoaded', function () {
    addDownloadTracking();

    /** START: site-search related Google Analytics */
    const siteSearchInput = document.getElementById(searchInputElementId);

    // Add these to the window object for navigation.js to detect and fire before we change the window url
    window.analytics = {
      logSearchError,
      logSearchResult,
    };

    // Compare the search text each time it changes
    siteSearchInput.addEventListener('input', checkForResults);
    // Record a failed search if the user switches browser focus off the input
    siteSearchInput.addEventListener('blur', () => {
      /* Flush all other events to make sure we catch any clicks from successful searches
      The order of events varies between browsers, so having a nominal timeout allows any
      click events to fire and mark the search as a success before we try and log it as a failure here */
      setTimeout(() => {
        // focus in the results means user is selecting one by tabbing
        if (!document.getElementById('searchResultsContainer').contains(document.activeElement)) {
          logSearchResult({
            searchTerm: siteSearchInput.value,
            resultCount: document.getElementsByClassName('site-search__result').length,
            success: false,
          });
        }
      }, 100);
    });
    /** END: site-search related Google Analytics  **/
  });
}

setupAnalytics();
