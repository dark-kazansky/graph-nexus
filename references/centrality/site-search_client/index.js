async function getSynonymsList(address) {
  const synonyms = await fetch(address);
  const synonymsResult = await synonyms.text();
  return JSON.parse(synonymsResult);
}

async function loadSiteSearch() {
  const searchInputEl = document.getElementById('keylines-site-search-input');
  const searchResultsContainerEl = document.getElementById('searchResultsContainer');
  const searchResultsEl = document.getElementById('searchResults');
  const categoryFilterContainerEl = document.getElementById('categoryFilterContainer');
  const allCategoryFilterLabel = document.getElementById('all');
  const categoryFilterLookup = {};

  if (searchInputEl == null) {
    return;
  }

  Array.from(document.getElementsByClassName('site-search__category_filter_label')).forEach(
    (filter, index) => {
      categoryFilterLookup[filter.id] = index;
    },
  );
  const categoryFilterLength = Object.keys(categoryFilterLookup).length - 1;
  // The navigation index of the search input.
  const searchInputNavigationIndex = -1;
  // The navigation index of the category filter container.
  const categoryFilterContainerNavigationIndex = 0;
  let currentResultNavigationIndex = searchInputNavigationIndex;
  let categoryFilter = 'all';
  let searchResultLength = 0;
  let currentFilterCategoryIndex = 0;
  let currentSearchResultActive = null;
  let lastClickOnCategoryFilterContainer = false;
  const noSearchResultsEl = `
  <div class="search-result__none">
    No Results
  </div>
  `;

  // An abort controller allows the cancelling of previous asynchronous search requests which might interfere
  // with later requests or cancellations, and also avoids flickering results when typing/backspacing in the search input.
  let abortController;

  let productSynonymsApplied = false;

  let applyProductSynonyms = true;

  const productSynonymsList = await getSynonymsList(
    '/site-search/client/search-product-synonyms.json',
  );

  // A list of US->UK spelling to use in search queries.
  // Eg. searching 'color' will instead search for 'colour' as it appears in the SDK.
  const americanBritishSynonymsList = await getSynonymsList(
    '/site-search/client/search-synonyms.json',
  );
  let urlInfo = {};

  function categoryFilterContainerIsActive() {
    return currentResultNavigationIndex === categoryFilterContainerNavigationIndex;
  }

  function removeOldSearchResultHighlight() {
    if (currentSearchResultActive !== null) {
      currentSearchResultActive.classList.remove('site-search__result-active');
    }
  }

  function getActiveSearchResult() {
    return document.body.querySelector(
      `.site-search__result[data-index="${currentResultNavigationIndex}"`,
    );
  }

  function getActiveCategoryFilter() {
    return document.body.querySelector(
      `.site-search__category_filter_label[data-index="${currentFilterCategoryIndex}"`,
    );
  }

  function focusActiveCategoryFilter() {
    const activeFilter = getActiveCategoryFilter();
    if (activeFilter) {
      activeFilter.focus();
    }
  }

  function navigateSearchResults() {
    removeOldSearchResultHighlight();
    if (currentResultNavigationIndex > 0) {
      const newSearchResultActive = getActiveSearchResult();
      if (newSearchResultActive !== null) {
        newSearchResultActive.classList.add('site-search__result-active');
        newSearchResultActive.focus();
        currentSearchResultActive = newSearchResultActive;
        scrollSearchResults(newSearchResultActive);
      }
    }
  }

  function navigateFilterCategory() {
    const desiredFilter = document.body.querySelector(
      `.site-search__category_filter_label[data-index="${currentFilterCategoryIndex}"`,
    );
    if (desiredFilter) {
      toggleActiveCategoryFilter(desiredFilter);
    }
  }

  function showSearchResults(searchResult, query, originalQuery) {
    formatSearchResults(searchResult, query, originalQuery);
    updateResultsContainer();
  }

  // Cancel previous async fetch requests which might interfere with later requests/cancelled requests.
  function abortPreviousSearchRequest() {
    if (abortController) {
      abortController.abort();
    }
  }

  async function performSearch() {
    const { query, input } = getFormattedQuery(searchInputEl.value);

    abortPreviousSearchRequest();
    abortController = new AbortController();
    // show no results if formatted query is empty but search input isn't
    if (query.length === 0 && searchInputEl.value.length > 0) {
      const searchResults = { hits: { hit: undefined } };
      showSearchResults(searchResults, query, input);
    } else {
      try {
        const searchUrl = `/site-search?query=${query}&category=${categoryFilter}`;
        const response = await fetch(searchUrl, { method: 'get', signal: abortController.signal });
        if (response.ok) {
          if (query.length > 0) {
            // some results will slip through, even if controller was aborted already.
            // final empty input check before showing the results panel (issue #984 in KG)
            const searchResults = await response.json();
            showSearchResults(JSON.parse(searchResults), query, input);
          }
        } else if (response.status === 401 || response.status === 404) {
          // An unauthorized/Not found request to the '/site-search' endpoint most likely means the user session has expired.
          // Redirect to the login page.
          window.location.href = '/login';
        }
      } catch (err) {
        // Catch the aborted fetch requests to avoid them being logged to the console.
      }
    }
  }

  function customSorting(results, query) {
    function removeOccurrences(sentence) {
      const regex = /@£!|!£@/g;
      return sentence.replace(regex, '');
    }

    function wordsToHighlight(text) {
      const regex = /@£!(.*?)!£@/g; // regex to match all words enclosed between @£! and !£@
      const matches = text.match(regex);
      if (matches) return matches.map(match => match.replace(/@£!|!£@/g, '').toLowerCase()); // remove @£! and !£@ from each match

      return [];
    }

    function getCommonWords(arr1, arr2) {
      const commonElements = arr1.filter(element => arr2.includes(element));
      return commonElements;
    }

    function calculateTotalDifference(sentence, words) {
      const sentenceLength = sentence.length;
      const sentenceEndIndex = sentenceLength - 1;

      let result = 0;
      // eslint-disable-next-line no-restricted-syntax
      for (const word of words) {
        const regex = new RegExp(`${word}(?!.*${word})`, 'i');
        const match = sentence.match(regex);

        if (match) {
          const wordEndIndex = match.index + word.length - 1;
          const difference = sentenceEndIndex - wordEndIndex;
          result += difference;
        }
      }

      return result;
    }

    const queryWords = query.toLowerCase().split(' ');
    const newScoredResults = [];

    results.forEach(resultItem => {
      const { highlights, fields } = resultItem;
      const { description, title } = highlights;
      const { _score, category } = fields;
      const oldScore = parseFloat(_score[0]);

      const wordsToHighlightInTitle = wordsToHighlight(title);
      const wordsToHighlightInDescription = wordsToHighlight(description);

      const commonWordsInTitle = getCommonWords(queryWords, wordsToHighlightInTitle);
      const commonWordsInDescription = getCommonWords(queryWords, wordsToHighlightInDescription);

      let newScore =
        oldScore + commonWordsInTitle.length * 100 + commonWordsInDescription.length * 10;

      // giving higher priority to docs or api title that tend to end with the searching word
      if (commonWordsInTitle.length > 0 && (category[0] === 'api' || category[0] === 'docs')) {
        const actualTitle = removeOccurrences(title.toLowerCase());
        const difference = calculateTotalDifference(actualTitle, commonWordsInTitle);

        newScore = difference === 0 ? newScore * newScore : newScore + newScore * (1 / difference);
      }

      const item = { ...resultItem, newScore };

      newScoredResults.push(item);
    });

    newScoredResults.sort((a, b) => b.newScore - a.newScore);
    return newScoredResults;
  }

  function formatSearchResults({ hits }, formattedQuery, originalQuery) {
    urlInfo = {};
    if (hits && hits.hit !== undefined) {
      const filteredResults = hits.hit.filter(
        ({ fields, highlights }) => fields !== undefined && highlights !== undefined,
      );

      const results = customSorting(filteredResults, formattedQuery);
      const formattedResults = results.map(({ fields, highlights }, index) => {
        const { category, url } = fields;
        const { description, title } = highlights;
        return searchResultItem(title, description, category[0], url[0], index + 1);
      });
      searchResultLength = formattedResults.length;

      if (formattedResults.length > 0) {
        if (productSynonymsApplied) {
          const value = showingResultsFor(formattedQuery, originalQuery);
          searchResultsEl.innerHTML = `${value}\n${formattedResults.join('\n')}`;
        } else {
          searchResultsEl.innerHTML = `${formattedResults.join('\n')}`;
        }
      } else {
        searchResultsEl.innerHTML = noSearchResultsEl;
      }
    } else {
      searchResultsEl.innerHTML = noSearchResultsEl;
    }
  }

  function toggleActiveCategoryFilter(element = allCategoryFilterLabel) {
    const currentActiveFilter = document.getElementsByClassName('category-filter_label-active')[0];
    if (currentActiveFilter) {
      currentActiveFilter.classList.remove('category-filter_label-active');
    }
    categoryFilter = element.id;
    if (currentFilterCategoryIndex !== categoryFilterLookup[element.id]) {
      currentFilterCategoryIndex = categoryFilterLookup[element.id];
    }
    element.classList.add('category-filter_label-active');
  }

  function updateResultsContainer() {
    searchResultsContainerEl.classList.add('visible');
    searchResultsEl.classList.add('visible');
    addEventListenersToResults();
  }

  function hideSearchResults() {
    // Abort any search requests that are yet to resolve.
    abortPreviousSearchRequest();
    searchResultsContainerEl.classList.remove('visible');
    searchResultsEl.classList.remove('visible');
    // Any keyboard navigation resets to the base index.
    currentResultNavigationIndex = searchInputNavigationIndex;
    removeOldSearchResultHighlight();
    toggleActiveCategoryFilter();
  }

  function getFormattedQuery(input) {
    const inputWords = input
      .replace(/[^a-zA-Z0-9. ]/g, '') // only keep alphabets numbers or dot in the query
      .trim() // remove any leading or terminating space
      .replace(/\s\s+/g, ' ') // replace any multiple spaces with single space
      .split(' '); // and split by space

    let formattedQuery = [];

    if (applyProductSynonyms) {
      inputWords.forEach(word => {
        // Replace the word that customer use with word that we use in KeyLines sdk
        formattedQuery.push(
          productSynonymsList[word] !== undefined ? productSynonymsList[word] : word,
        );
      });
      productSynonymsApplied = formattedQuery.join(' ') !== inputWords.join(' ');
    } else {
      productSynonymsApplied = false;
      formattedQuery = [...inputWords];
    }

    formattedQuery.forEach((word, index) => {
      // Replace US spelling with UK spelling
      formattedQuery[index] =
        americanBritishSynonymsList[word] !== undefined ? americanBritishSynonymsList[word] : word;
    });
    return { query: formattedQuery.join(' '), input: inputWords.join(' ') };
  }

  function getFormattedDescription(text) {
    // Remove any html tags in the description text.
    return addHighlightingToText(text.replace(/<(.*?)>/g, ''));
  }

  function addHighlightingToText(text) {
    // Add background highlighting to text that is tagged from aws as a search match.
    const tagRegex = /(@£!)(.*?)(!£@)/gi;
    return text.replace(tagRegex, '<span class="search-result__highlighted_text">$2</span>');
  }

  function getFormattedTitle(title) {
    // Remove whitespace from methods and add highlighting.
    return addHighlightingToText(title.replace(/ \. /g, '.'));
  }

  function getFormattedCategory(category) {
    return category === 'api' ? 'API' : category.charAt(0).toUpperCase() + category.slice(1);
  }

  function showingResultsFor(query, originalQuery) {
    const formattedQuery = query.length > 40 ? `${query.slice(0, 40)}...` : query;
    const originalFormattedQuery =
      originalQuery.length > 40 ? `${originalQuery.slice(0, 40)}...` : originalQuery;
    return `<div class="search-result__showing_for">Showing results for <span class="search-result__showing_for_query" id="keylines-site-search-showing-for">${formattedQuery}<span></div>
    <div class="search-result__search_for">Search instead for <span class="search-result__search_for_query">${originalFormattedQuery}<span></div>`;
  }

  function searchResultItem(title, description, category, url, resultIndex) {
    const isExternalResult = ['blog', 'webinar'].includes(category);
    const formattedDescription = getFormattedDescription(description);
    const formattedTitle = getFormattedTitle(title);

    const formattedCategoryTag = getFormattedCategory(category);
    const externalLinkIcon = isExternalResult ? `<i class="fas fa-external-link-alt"></i>` : '';
    const absoluteUrl = isExternalResult ? url : `/${url}`;

    urlInfo[resultIndex] = {
      url: absoluteUrl,
      external: isExternalResult,
      tag: category,
    };

    return `
    <div class="site-search__result" data-index='${resultIndex}' data-url='${absoluteUrl}' tabindex='0'>
      <div class="search-result__tag">
        ${formattedCategoryTag}
      </div>
      <div class="search-result__title">
        ${formattedTitle}
        ${externalLinkIcon}
      </div>
      <div class="search-result__description">
        ${formattedDescription}
      </div>
    </div>
  `;
  }

  // Prevents scrolling the document if at the extents of the search results container.
  function checkForSearchResultsContainerExtents(event) {
    if (searchResultsContainerEl.contains(event.target)) {
      // Check for scrolling above the top or below the search results container.
      if (
        (searchResultsContainerEl.scrollTop < 5 && event.deltaY < 0) ||
        (event.deltaY > 0 &&
          searchResultsContainerEl.scrollHeight -
            searchResultsContainerEl.clientHeight -
            searchResultsContainerEl.scrollTop <
            5)
      )
        event.preventDefault();
    }
  }

  function scrollSearchResults(resultElement) {
    // Cancel if DOM doesn't support scrollBy.
    if (window.scrollBy === false) return;
    const standardOffset = 100;
    const filterCategoryHeight = categoryFilterContainerEl.getBoundingClientRect().bottom;
    const topOfActiveResult = resultElement.getBoundingClientRect().top;
    const bottomOfActiveResult = resultElement.getBoundingClientRect().bottom;
    // Detect if current item is out of view and scroll to it if it is.
    if (topOfActiveResult < filterCategoryHeight) {
      searchResultsContainerEl.scrollBy({
        // Set a minimum scroll size to prevent scroll jumping.
        top:
          topOfActiveResult < -standardOffset
            ? topOfActiveResult - standardOffset
            : -standardOffset,
        behavior: 'smooth',
      });
    } else if (bottomOfActiveResult > searchResultsContainerEl.clientHeight) {
      searchResultsContainerEl.scrollBy({
        top: bottomOfActiveResult - searchResultsContainerEl.clientHeight,
        behavior: 'smooth',
      });
    }
  }

  const wheelEvent = 'onwheel' in document.createElement('div') ? 'wheel' : 'mousewheel';
  document.addEventListener(wheelEvent, checkForSearchResultsContainerExtents, {
    passive: false,
  });

  function activeSearch() {
    // There is an active search if either:
    // 1. There is an active search and the filter category was last clicked on.
    // 2. The current active element is a category filter label or a search result.

    if (lastClickOnCategoryFilterContainer === true) {
      return true;
    }
    const activeElement = document.activeElement;
    return (
      activeElement !== null &&
      (activeElement === searchInputEl ||
        activeElement.classList.contains('site-search__result') ||
        activeElement.classList.contains('site-search__category_filter_label'))
    );
  }

  // Perform a search whenever there is an input change in the search input.
  searchInputEl.addEventListener('input', async () => {
    if (searchInputEl.value.length > 0) {
      applyProductSynonyms = true;
      await performSearch();
    } else {
      hideSearchResults();
    }
  });

  // External links are opened into a new tab.
  function openSearchResultLink(index) {
    const { url, external, tag } = urlInfo[index];
    // fire analytics if configured
    if (window.analytics) {
      window.analytics.logSearchResult({
        searchTerm: searchInputEl.value,
        resultCount: searchResultLength,
        success: true,
        url,
        tag,
      });
    }
    hideSearchResults();
    if (external) {
      window.open(url);
    } else {
      // eslint-disable-next-line no-restricted-globals
      location.href = url;
    }
  }

  searchInputEl.addEventListener('focus', async () => {
    if (searchInputEl.value.length > 0) {
      // This might duplciate a search request if clicking on the search input, but the initial one will be aborted.
      await performSearch();
    }
  });

  document.addEventListener('click', async event => {
    const { target } = event;
    lastClickOnCategoryFilterContainer = false;
    if (target.classList.contains('site-search__category_filter_label')) {
      // Do a new search based on the new category filter.
      event.preventDefault();
      // Set the navigation index
      currentResultNavigationIndex = categoryFilterContainerNavigationIndex;
      toggleActiveCategoryFilter(target);
      await performSearch();
    } else if (target === categoryFilterContainerEl) {
      // Clicking on the category filter background maintains an active search and
      // allows keyboard navigation of the categories.
      lastClickOnCategoryFilterContainer = true;
      currentResultNavigationIndex = categoryFilterContainerNavigationIndex;
      navigateSearchResults();
    } else if (target === searchInputEl && searchInputEl.value) {
      // Do a new search if the search input is now in focus.
      currentResultNavigationIndex = -1;
      await performSearch();
    } else if (target.classList.contains('search-result__showing_for_query')) {
      searchInputEl.value = document.getElementById('keylines-site-search-showing-for').innerText;
      // Do a new search if the search input is now in focus.
      currentResultNavigationIndex = -1;
      await performSearch();
    } else if (target.classList.contains('search-result__search_for_query')) {
      // Do a new search if the search input is now in focus.
      currentResultNavigationIndex = -1;
      applyProductSynonyms = false;
      await performSearch();
    } else {
      // Hide search results if clicking elsewhere on the page.
      hideSearchResults();
    }
  });

  function arrowDownUpHandler(key) {
    currentResultNavigationIndex =
      key === 'ArrowDown'
        ? Math.min(searchResultLength, currentResultNavigationIndex + 1)
        : Math.max(searchInputNavigationIndex, currentResultNavigationIndex - 1);

    // Focus the search input if we have navigated to it.
    if (key === 'ArrowUp' && currentResultNavigationIndex === searchInputNavigationIndex) {
      searchInputEl.focus();
    }

    if (categoryFilterContainerIsActive()) {
      focusActiveCategoryFilter();
    } else {
      navigateSearchResults();
    }
  }

  async function arrowLeftRightHandler(key) {
    if (categoryFilterContainerIsActive()) {
      currentFilterCategoryIndex =
        key === 'ArrowLeft'
          ? Math.max(0, currentFilterCategoryIndex - 1)
          : Math.min(categoryFilterLength, currentFilterCategoryIndex + 1);
      focusActiveCategoryFilter();
      navigateFilterCategory();
      await performSearch();
    }
  }

  async function tabHandler(shiftKeyDown, event) {
    // Tab key with Shift Key down reverses the direction.
    if (
      (!shiftKeyDown &&
        searchResultLength > 0 &&
        currentResultNavigationIndex === searchResultLength) ||
      (shiftKeyDown && currentResultNavigationIndex === searchInputNavigationIndex)
    ) {
      // On the last search result; close the search box and go to next tab index
      hideSearchResults();
    } else if (!shiftKeyDown && currentResultNavigationIndex === searchInputNavigationIndex) {
      // If entering the category filter container, always start at the first label
      toggleActiveCategoryFilter();
      currentResultNavigationIndex++;
      await performSearch();
    } else if (categoryFilterContainerIsActive()) {
      // In the category filter container
      if (shiftKeyDown && currentFilterCategoryIndex === 0) {
        currentResultNavigationIndex--;
      }
      if (!shiftKeyDown && currentFilterCategoryIndex === categoryFilterLength) {
        // On the last category filter; close the searchbox and go to next tab index
        hideSearchResults();
      } else {
        // Toggle the category filters.
        currentFilterCategoryIndex = shiftKeyDown
          ? Math.max(categoryFilterContainerNavigationIndex, currentFilterCategoryIndex - 1)
          : Math.min(categoryFilterLength, currentFilterCategoryIndex + 1);
        navigateFilterCategory();
        await performSearch();
      }
    } else if (
      currentResultNavigationIndex > 0 &&
      currentResultNavigationIndex <= searchResultLength
    ) {
      // Already focussed the correct element, so don't do it again.
      event.preventDefault();

      if (shiftKeyDown) {
        // Tab and Shift key down navigates 'backwards'.
        currentResultNavigationIndex--;
        navigateSearchResults();
        if (categoryFilterContainerIsActive()) {
          focusActiveCategoryFilter();
        }
      } else {
        currentResultNavigationIndex++;
        navigateSearchResults();
      }
    }
  }

  function enterKeyHandler() {
    if (currentResultNavigationIndex > categoryFilterContainerNavigationIndex) {
      openSearchResultLink(currentResultNavigationIndex);
    }
  }

  function escapeKeyHandler() {
    hideSearchResults();
    searchInputEl.value = '';
    searchInputEl.focus();
    toggleActiveCategoryFilter();
  }

  document.addEventListener('keydown', async event => {
    const { key, shiftKey } = event;

    if (document.activeElement !== searchInputEl && key === '/') {
      // Focus the search input on slash key.
      event.preventDefault();
      searchInputEl.focus();
      await performSearch();
    }

    /*
      If there is an active search, then allow keyboard navigation.

      Up/Down navigation:
        The currentResultNavigationIndex controls vertical navigation:
        Search Input: -1
        Category Filter Container: 0
        Search Result Items: 1 - 100
      
      Left/Right navigation:
        If in the Category Filter Container (currentResultNavigationIndex = 0), then allow left/right navigation
        through the filter labels by incrementing/decrementing the currentCategoryFilter index.

      Tab key navigation:
        The tab key can also be used to navigate through an active search.
        1.  When in the Search Input (currentResultNavigationIndex = 0) the tab key will navigate into the Category Filter Container.
        2.  When in the Category Filter Container the tab key will navigate through the filters, and down/up arrows keys can be 
            used to navigate through the filtered search results. If tabbing through all of the labels, the search will close 
            and the next tab item will be in focus.
        3.  When in the Search Result Items, the tab key will navigate down the search result list.
        4.  Pressing tab key + shift key will reverse the above.
        5.  Entering the search input from either side will perform a new search if there is a value in the input.
    */
    if (activeSearch()) {
      switch (key) {
        case 'ArrowDown':
        case 'ArrowUp':
          event.preventDefault();
          arrowDownUpHandler(key);
          break;
        case 'ArrowLeft':
        case 'ArrowRight':
          arrowLeftRightHandler(key);
          break;
        case 'Tab':
          tabHandler(shiftKey, event);
          break;
        case 'Enter':
          event.preventDefault();
          enterKeyHandler();
          break;
        case 'Escape':
          escapeKeyHandler();
          break;
        default:
          // do nothing
          break;
      }
    }
  });

  function addEventListenersToResults() {
    Array.from(document.getElementsByClassName('site-search__result')).forEach(result => {
      result.addEventListener('click', () => {
        const resultIndex = result.getAttribute('data-index');
        if (resultIndex) {
          hideSearchResults();
          openSearchResultLink(+resultIndex);
        }
      });
    });
  }

  /* 
    Handle Storybook and Playground pages. There are embedded iFrames on these pages, and we need to listen to click events
    on these to close the search results container, but we can only access them once their content is loaded.
    These iFrames don't expose load events, so we do an interval check until they are accessible.
  */
  let interval;
  function addClickEventToStorybookIFrames() {
    interval = setInterval(() => {
      if (storybookIFrame !== null && storybookIFrame.contentDocument) {
        storybookIFrame.contentDocument.body.addEventListener('click', () => {
          hideSearchResults();
        });

        // The chartIFrame is embedded in the storybookIFrame, so is only accessed once the parent is available.
        const chartIFrame = storybookIFrame.contentDocument.getElementById(
          'storybook-preview-iframe',
        );
        if (chartIFrame !== null && chartIFrame.contentDocument) {
          chartIFrame.contentDocument.body.addEventListener('click', () => {
            hideSearchResults();
          });
          // Once click events are added, clear the setInterval.
          clearInterval(interval);
        }
      }
    }, 2000);
  }

  function addClickEventToPlaygroundIFrames() {
    const playgroundIFrame = document.getElementById('playground-wrapper');
    interval = setInterval(() => {
      if (playgroundIFrame !== null && playgroundIFrame.contentDocument) {
        playgroundIFrame.contentDocument.body.addEventListener('click', () => {
          hideSearchResults();
        });
        // The chartIFrame is embedded in the playgroundIFrame, so is only accessed once the parent is available.
        const chartIFrame = playgroundIFrame.contentDocument.querySelectorAll('iframe');
        if (chartIFrame.length > 0) {
          chartIFrame.forEach(iframe => {
            if (iframe !== null && iframe.contentDocument) {
              iframe.contentDocument.body.addEventListener('click', () => {
                hideSearchResults();
              });
            }
          });
          // Once click events are added, clear the setInterval.
          clearInterval(interval);
        }
      }
    }, 2000);
  }

  const storybookIFrame = document.getElementById('storybook');
  const playgroundIFrame = document.getElementById('playground-wrapper');
  if (storybookIFrame !== null) {
    addClickEventToStorybookIFrames();
  } else if (playgroundIFrame !== null) {
    addClickEventToPlaygroundIFrames();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  loadSiteSearch();
});
