//
//     Copyright © 2011-present Cambridge Intelligence Limited.
//     All rights reserved.
//

/* globals L,map,Mustache,prettyPrint,Playground */

// Sdk namespace, use this for functions available to other js files
var KL_SDK = KL_SDK || {};

// Used to determine whether scrollspy should scroll side navigation
// to prevent overscroll from fighting the user's scroll
var inSideNav = false;

// Records when fullscreen is toggled when chart is not visible
// - so it can be fitted when it is next shown
var dueChartZoom = false;

function debounce(func, wait) {
  var timeout;
  return function () {
    var context = this;
    var args = arguments;
    var later = function () {
      timeout = null;
      func.apply(context, args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
    if (!timeout) {
      func.apply(context, args);
    }
  };
}

// Cookie access code from http://www.quirksmode.org/js/cookies.html
function createCookie(name, value, days) {
  var expires = '';
  if (days) {
    var date = new Date();
    date.setTime(date.getTime() + days * 24 * 60 * 60 * 1000);
    expires = '; expires=' + date.toGMTString();
  }
  document.cookie = name + '=' + value + expires + '; path=/';
}

function readCookie(name) {
  var nameEQ = name + '=';
  var ca = document.cookie.split(';');
  for (var i = 0; i < ca.length; i++) {
    var c = ca[i];
    while (c.charAt(0) === ' ') {
      c = c.substring(1, c.length);
    }
    if (c.indexOf(nameEQ) === 0) {
      return c.substring(nameEQ.length, c.length);
    }
  }
  return null;
}

function getURLHashMap() {
  const paramList = window.location.hash.substr(1).split('&');
  const urlHashMap = new Map();
  paramList.forEach(function (entry) {
    const split = entry.split('=');
    if (split.length === 2) {
      urlHashMap.set(split[0], split[1]);
    } else {
      urlHashMap.set(entry);
    }
  });
  return urlHashMap;
}

function updateURLHash(urlHashMap) {
  let newUrlHash = '';
  urlHashMap.forEach(function (hashValue, key) {
    if (newUrlHash.length > 0) {
      newUrlHash += '&';
    }
    newUrlHash += key;
    if (hashValue) {
      newUrlHash += '=' + hashValue;
    }
  });
  window.location.hash = newUrlHash;
}

function readURLHashEntry(name) {
  return getURLHashMap().get(name);
}

function getRenderingMode() {
  return readURLHashEntry('mode') || readCookie('mode') || 'auto';
}

function updateURLHashEntry(name, value) {
  const urlHashMap = getURLHashMap();
  urlHashMap.set(name, value);
  updateURLHash(urlHashMap);
}

// eslint-disable-next-line no-unused-vars
function removeURLHashEntry(name) {
  const urlHashMap = getURLHashMap();
  urlHashMap.delete(name);
  updateURLHash(urlHashMap);
}



function toggleFullScreen(evt) {
  if (KeyLines.fullScreenCapable()) {
    var elem = document.getElementById('fullscreen');
    KeyLines.toggleFullScreen(elem, onFullScreen);
  }
  if (evt) {
    evt.preventDefault();
  }
}

function onFullScreen(isFullScreen) {
  // toggle some CSS classes to get the right look
  $('#fullscreen').toggleClass('fullscreenrow');
  $('#row').toggleClass('fullscreenrow row');
  $('#container').toggleClass('fullscreenrow container');
  $('.chart-wrapper .lhs').toggleClass('fullscreenlhs');
  $('.chart-wrapper .rhs').toggleClass('fullscreenrhs');
  $('#keyline').toggleClass('fullscreenrow cicontent');
  $('#fullIcon').toggleClass('fa-expand fa-compress');
  $('#rhscontent').toggleClass('span4');
  $('#fullscreenButton').toggleClass('fshide disabled');
  $('#fullscreenDisabled').toggleClass('fshide disabled');
  $('.chart-wrapper').toggleClass('fullscreenchart');

  var el = $(this);
  $('.rhs').toggleClass('closed');
  el.toggleClass('collapser-button-on');

  // resize the component
  if (isFullScreen) {
    $('#demorhscontent').removeClass('closed');
    $('#titlebarbuttons').addClass('shift-left');

    $('#rhscontent').css({
      position: 'absolute',
      right: 0,
      left: 'auto',
      // top: -55,
      'z-index': 9999,
    });
    $('#rhscontent').appendTo('#fullscreen');
    $('#moreContainer').appendTo('#fullscreen');

    // hide legend if present
    if ($('#legend')) {
      $('#legend').hide();
    }
    // move popover/contextMenus
    $('.floating').appendTo('#keyline');
  } else {
    $('#fullscreenButton').removeClass('active btn-kl');

    $('#rhscontent').prependTo('.chart-wrapper .rhs');
    $('#moreContainer').appendTo('#moreParent');

    // move the demo rhs panel back to where it was
    $('#rhscontent').css({
      position: 'relative',
      left: 0,
      top: 0,
      'margin-left': '',
      'z-index': 0,
    });

    // restore legend if present
    if ($('#legend')) {
      $('#legend').show();
    }
    $('.floating').appendTo('body');
  }

  if (isMappingDemo()) {
    // due to some animations in the Leaflet resize action
    // sometimes it can "forget" to invalidate the current state
    // for a redraw
    map.invalidateSize();
  }

  if (document.getElementById('lhsVisual').classList.contains('is-visible')) {
    // zoom-fit chart elements, but not timebar ones
    Object.keys(KeyLines.components).forEach(function (id) {
      var component = KeyLines.components[id];
      if (id.indexOf('chart') !== -1) component.zoom('fit');
    });
  } else {
    // flag to zoom later
    dueChartZoom = true;
  }
}

// This is set (optionally) by declaring demoId in the jade file
// It is used for various demo-specific behaviour
function getDemoId() {
  var container = document.getElementById('container');

  if (container) {
    return container.dataset.demoid;
  }

  return undefined;
}

function isMappingDemo() {
  return getDemoId() === 'mapping';
}

// Monkey-patch mustache so that it de-pretty-prints templates.
// This is required for some demos.
function patchMustache() {
  if (typeof Mustache !== 'undefined') {
    var origfn = Mustache.to_html;
    var flattenRegex = /(\r\n|\n|\r)\s*/gm;

    Mustache.to_html = function (template, view, partials, sendFun) {
      return origfn.call(this, template.replace(flattenRegex, ''), view, partials, sendFun);
    };
  }
}
patchMustache();

// Handle events so that scrollspy and accordions work well together
var adjustOnShown = false;

var adjustMenuScrollPosition = debounce(function () {
  // checks if mouse is over the sidenav
  if (!inSideNav) {
    // need to check, and maybe adjust, the scroll position
    var container = $('.scrollspy');
    var active = $('.scrollspy .active');

    // downloads page has menu-toggle permanently active
    if (active && active[1] && active[0].id === 'menu-toggle') {
      if (active[1].id) active = $('#' + active[1].id);
    }
    // find position of the active element
    var activePos = active.position();
    if (!activePos) {
      return;
    }
    var isHeader = active.hasClass('accordion-heading');
    var parentPos = { top: 0 };
    if (!isHeader) {
      parentPos = active.offsetParent().position();
    }
    var floatingHeaderHeight = $('.accordion-heading:not(.collapsed)').height();
    var activePosition = activePos.top + parentPos.top - floatingHeaderHeight;

    // we make bigger scroll jumps going down so animate that way, but not going up
    if (container.height() - floatingHeaderHeight < activePosition + active.height()) {
      container.animate({
        scrollTop: container.scrollTop() + activePosition - 50,
      });
    } else if (activePosition < 0) {
      container.scrollTop(container.scrollTop() + activePosition - 50);
    }
    refreshScrollSpy();
  }
  styleHeaders();
}, 250);

function styleHeaders() {
  $('.kl-sidenav .collapse').each(function () {
    $(this).prev('.accordion-heading').toggleClass('collapsed', !$(this).hasClass('in'));
  });
}
$(document).on('show', '.kl-sidenav .collapse', function () {
  if (adjustOnShown) {
    adjustOnShown = false;
  }
  adjustMenuScrollPosition();
});
$(document).on('hide', '.kl-sidenav .collapse', function () {
  $(this)
    .prev('.accordion-heading')
    .on('click', function (evt) {
      $(this).off('click');
      openMenuSection(evt);
    });
  adjustMenuScrollPosition();
});

function openDemoPlayground() {
  const url = window.location.pathname;
  const pageName = url.slice(1, url.indexOf('.htm'));

  var data;
  var fixedSrc;
  var html;
  var css;

  Promise.all([
    fetch(pageName + '.js')
      .then(response => response.text())
      .then(
        src =>
          (fixedSrc = src
            .replace(/from '\.\/.*-data\.js';/, "from './data';")
            .replace(/KeyLines\.mode\(getRenderingMode\(\)\);/, ''))
      ),
    fetch(pageName + '-data.js')
      .then(response => {
        if (response.ok) {
          return response.text();
        }
      })
      .then(text => (data = text)),
    fetch(pageName + '.css')
      .then(response => {
        if (response.ok) {
          return response.text();
        }
      })
      .then(demoCss => (css = demoCss)),
    fetch(pageName + '/playground-html')
      .then(response => response.text())
      .then(demoHtml => (html = demoHtml)),
  ]).then(() => {
    window.open('/playground.htm#' + Playground.encode(fixedSrc, data, html, css));
  });
}

function openMenuSection(evt) {
  var target = $(evt.target);
  // IE11 has issues over-activating this event handler, so need additional checks to make sure
  // we only act on it in the right circumstances, see #1433
  var isHeader = target.hasClass('accordion-heading');
  var isChildNav = target.parent().hasClass('accordion-inner');
  var isIcon = target.parent().hasClass('accordion-heading');
  if (isHeader || isChildNav || isIcon) {
    if (isChildNav) {
      // We might need to open the accordion
      var collapseParent = target.closest('.kl-sidenav .collapse');
      if (collapseParent.length > 0 && !collapseParent.hasClass('in')) {
        // need to show a new accordion menu
        collapseParent[0].classList.add('in');
        adjustOnShown = true;
        adjustMenuScrollPosition();
      }
    } else if (isIcon) {
      // if user clicked the icon we need to find the body text differently
      var bodyParent = target.closest('.accordion-heading').next('.accordion-body');
      setTimeout(function () {
        if (bodyParent.hasClass('in')) {
          bodyParent.addClass('in');
          styleHeaders();
        }
      }, 100);
    }
  }
}

// open closed accordions when their members are scrolled over
$(document).on('activate', '[data-spy="scroll"]', function (event) {
  openMenuSection(event);
  adjustMenuScrollPosition();
});

$.fn.isInViewport = function () {
  var elementTop = $(this).offset().top;
  var elementBottom = elementTop + $(this).outerHeight();
  var viewportTop = $(window).scrollTop() + 150;
  var viewportBottom = viewportTop + $(window).height() - 100;
  return elementBottom > viewportTop && elementTop < viewportBottom;
};

function scrollContentPage(anchor) {
  if (anchor) {
    $(window).scrollTop($(anchor).offset().top);
    return;
  }

  // need to check, and maybe adjust, the scroll position
  var active = $('.kl-sidenav li.active').find('a');
  if (active && active[0]) {
    // find the id of the section it was on
    var id = $(active[0]).data('anchor') || active[0].hash;
    if ($(id).offset()) {
      // scrollTop on the window object is the most reliable way to make the whole page scroll
      // cross-browsers I found
      $(window).scrollTop($(id).offset().top);
    }
    // if the nav menu item is out of the view, scroll the menu to it
    if (!$(active[0]).isInViewport()) {
      adjustMenuScrollPosition();
    }
  }
}

// resets scrollspy so it recalculates the size of each section
function refreshScrollSpy() {
  $('[data-spy="scroll"]').each(function () {
    $(this).scrollspy('refresh');
  });
}

window.addEventListener('DOMContentLoaded', function () {
  // set up cookies
  $('.cookie-accept').click(function () {
    document.cookie = 'ci-accept-cookies=1; max-age=31536000; path=/';
    $('#cookie-banner').animate({
      height: 0,
      margin: 0,
      padding: 0,
      overflow: 'hidden',
    });
  });

  // if page is an iframe, hide the banner as there's already one on the root page
  if (window.location !== window.parent.location) $('#cookie-banner').css('height', '0px');


  prettyPrint();


  // API navbar
  if ($('#nav-wrapper').length) {
    $('#nav-wrapper').affix({
      offset: { top: $('#nav-wrapper').offset().top - 72 },
    });
  }

  $('#menu-toggle').click(function () {
    $('.documentation-sidebar').toggleClass('expanded');
  });

  // manually control interface collapse
  $('.expandcontrol').click(function () {
    var target = $(this.getAttribute('data-collapse-target'));
    var label = $('.collapse-label', this);
    var icon = $('i.fa', this);
    if (target[0].className.match(/in/)) {
      label.text(' Show');
      icon.removeClass('fa-caret-down');
      icon.addClass('fa-caret-right');
      $(target).collapse('hide');
    } else {
      label.text(' Hide');
      icon.removeClass('fa-caret-right');
      icon.addClass('fa-caret-down');
      $(target).collapse('show');
    }

    setTimeout(function () {
      refreshScrollSpy();
    }, 400);
  });

  function logDownloadInGA() {
    if (!window.ga) {
      return;
    }

    const mainDownload = document.getElementById('main-download');

    if (mainDownload) {
      mainDownload.addEventListener('click', function () {
        window.ga('send', 'event', 'download', 'standard');
      });
    }
  }

  document.addEventListener('click', function (event) {
    var navigatedHash = event.srcElement.hash ? event.srcElement.hash.slice(1) : null;
    // refresh scrollspy if user has used an anchor to navigate
    if (typeof navigatedHash === 'string' && document.getElementById(navigatedHash))
      refreshScrollSpy();
  });

  // refresh scrollspy if user has a page anchor active
  if (window.location.hash) refreshScrollSpy();

  $('#fullscreenButton').click(toggleFullScreen);
  $('#fullscreenDisabled').click(toggleFullScreen);
  $('#openPlayground').click(openDemoPlayground);

  // Enable Fullscreen only for CANVAS
  if (typeof KeyLines === 'function') {
    var enableFullScreen = KeyLines.fullScreenCapable();
    $('#fullscreenButton').toggleClass('fshide', !enableFullScreen);
    $('#fullscreenDisabled').toggleClass('fshide', enableFullScreen);
  }

  var isRhsOpen = true;
  if ($('#toggleRight').length) {
    $('#toggleRight').click(function () {
      var el = $('#rhscontent');

      // remove pixels and cast to number
      var elWidth = el.width();
      var buttonWidth = $('#toggleRight').width();

      // 17 is the offset for the tab, 5 is padding
      if (isRhsOpen) {
        el.animate({ right: 0 - elWidth + buttonWidth - 17 - 5 }, 200);
      } else {
        el.animate({ right: 0 }, 200);
      }
      isRhsOpen = !isRhsOpen;

      // swap the icons
      $('#toggleIcon').toggleClass('icon-chevron-down icon-chevron-up');
    });
  }

  /*
   * Stop the main content from scrolling when scrolling the sidenav
   */
  // Disable content scrolling on the sidenav
  $('.kl-sidenav').on('mouseover touchstart', function () {
    inSideNav = true;
  });

  // Disable content scrolling back when leaving the sidenav (default behaviour)
  $('.kl-sidenavcontent').on('mouseover touchstart', function () {
    inSideNav = false;
  });

  $(window)
    .scroll(function () {
      KL_SDK.updateFooterStyle();
    })
    .scroll();

  $(window).resize(function () {
    refreshScrollSpy();
  });

  function syncPageScroll(anchor) {
    // now look at the menu and scroll the page on the right to match the right signature
    scrollContentPage(anchor);
    // Some DOM elements have been hidden, so refresh the scroll spy plugin
    refreshScrollSpy();
  }

  var isApiRef = $('.kl-sidenav.apiref').length > 0;
  var isDownloadPage = $('.kl-sidenav.downloadmenu').length > 0;

  styleHeaders();

  logDownloadInGA();

  // Scroll the sidenav if the active item is out of view
  if (isApiRef || isDownloadPage) {
    // sync the scrollspy plugin with the latest changes and scroll the content to the right place
    syncPageScroll(document.location.hash);
  }

  $('.accordion-toggle[data-anchor]').on('click', function () {
    document.location.hash = $(this).attr('data-anchor');
  });

  /*
   * API Reference method filtering
   */
  var $searchInput = $('#nav-search');
  var $headings = $('.accordion-heading');
  var $bodies = $('.accordion-body');
  var $links = $('.accordion-inner li a');

  /**
   * Returns the current sanitized search value.
   */
  function getInputValue() {
    return $searchInput.val().trim().toLowerCase();
  }

  /**
   * Triggers the search for a given input.
   *
   * @param {string} input The filtering string
   */
  function triggerSearch(input) {
    // Open all sections
    $headings.removeClass('collapsed');
    $bodies.addClass('in').css('height', 'auto');

    // Hide the list item if it doesn't match with the user input
    $.each($links, function () {
      var methodName = $(this).text().toLowerCase();
      var doesMatch = methodName.indexOf(input) > -1;
      var $li = $(this).parent();
      $li.toggleClass('hidden', !doesMatch);
    });

    // Hide the heading section if no match in its title and in its children
    $.each($headings, function () {
      var $ul = $(this).next().find('.accordion-inner');
      var doesHeadingMatch = $(this).text().toLowerCase().indexOf(input) > -1;
      var areAllLinksHidden = $ul.children().length === $ul.children('.hidden').length;

      $(this).toggleClass('hidden', !doesHeadingMatch && areAllLinksHidden);

      if (doesHeadingMatch) {
        // Show all list items back for which their heading matches
        $(this).next('.accordion-body').find('li.hidden').removeClass('hidden');
      }
    });

    // Hide navigation panel if all sections are hidden
    var areAllHeadingsHidden = $headings.length === $headings.filter('.hidden').length;
    $('.accordion-group').toggleClass('hidden', areAllHeadingsHidden); // Hide the heading
    $('#filter-no-match').toggleClass('hidden', !areAllHeadingsHidden); // Show the "No matches" message
  }

  $searchInput.on('input', function () {
    triggerSearch(getInputValue());
  });

  /**
   * Call toDataURL on the current demo and open a new tab
   * @param width
   * @param height
   * @param opts
   * @private
   */
  // eslint-disable-next-line no-underscore-dangle
  window._takeScreenshot = function (width, height, opts) {
    if (window.chart) {
      var exportOpts = opts || {
        gradient: false,
        fit: 'exact',
      };
      var callback = function (dataUrl) {
        var image = new Image();
        image.src = dataUrl;
        window.open('').document.write(image.outerHTML);
      };
      var promise = window.chart.toDataURL(width, height, exportOpts, callback);
      if (promise && promise.then) {
        promise.then(callback);
      }
    }
  };

  // Control the header's floating nav panel that shows when the window is small
  var mainNavCollapse = document.getElementById('nav-menu-collapsible');
  var mainNavCollapseButton = document.getElementById('nav-menu-button');
  var mainNavCollapseButtonIcon = document.getElementById('nav-menu-button-icon');

  document.addEventListener('click', function (event) {
    // open the menu if not already, and if target is the button or icon
    if (!mainNavCollapseButton) return;
    if (
      !mainNavCollapseButton.classList.contains('in') &&
      (event.target === mainNavCollapseButton || event.target === mainNavCollapseButtonIcon)
    ) {
      mainNavCollapse.classList.add('in');
      mainNavCollapseButton.classList.add('in');
      mainNavCollapseButton.classList.add('btn-rounded');
    } else {
      // closes if user clicks something else or the menu is open
      mainNavCollapse.classList.remove('in');
      mainNavCollapseButton.classList.remove('in');
    }
  });

  // Controls the tab UI
  function openTabPanel(tabGroupName, tabTarget) {
    // add the loading note if we're loading data
    if (tabTarget.name === 'data') {
      $('#loading').css('display', 'block');
      setTimeout(loadData, 20);
    } else loadData();

    function loadData() {
      if (tabGroupName) {
        var groupSelector = '[data-tab-group="' + tabGroupName + '"]';
        var tabcontent = document.querySelectorAll(groupSelector + ' .tabcontent');
        for (var j = 0; j < tabcontent.length; j++) {
          tabcontent[j].classList.remove('is-visible');
        }
        var tablinks = document.querySelectorAll(groupSelector + ' .tablinks');
        for (var k = 0; k < tablinks.length; k++) {
          tablinks[k].classList.remove('active');
        }
        document.getElementById(tabTarget.name).classList.add('is-visible');
        // Control whether to show the source code or the chart
        if (tabGroupName === 'rhs') {
          if (tabTarget.name !== 'sourceTab') {
            if (document.getElementById('lhsSource').classList.contains('is-visible')) {
              document.getElementById('lhsSource').classList.remove('is-visible');
              document.getElementById('lhsVisual').classList.add('is-visible');
              if (dueChartZoom) {
                // Delay added to ensure canvas is correct size before graph is redrawn
                // 15ms is long enough but could be shortened
                setTimeout(function () {
                  // zoom-fit chart elements when exiting source tab
                  Object.keys(KeyLines.components).forEach(function (id) {
                    var component = KeyLines.components[id];
                    if (id.indexOf('chart') !== -1) component.zoom('fit');
                  });
                }, 15);
                dueChartZoom = false;
              }
            } else {
              document.getElementById('lhsVisual').classList.add('is-visible');
            }
          } else {
            document.getElementById('lhsSource').classList.add('is-visible');
            document.getElementById('lhsVisual').classList.remove('is-visible');
          }
        }
        // The data tab can freeze the browser, changing the DOM update order.
        // This timeout reapplies the current settings to make sure they're completed.
        setTimeout(function () {
          $('#loading').css('display', 'none');
          document.getElementById(tabTarget.name).classList.add('is-visible');
          tabTarget.classList.add('active');
        }, 10);
      }
      return true;
    }
  }

  function setupTabPanel() {
    // set up event listeners to switch between tabs
    var tabButtons = document.querySelectorAll('[data-tab-group] .tablinks');
    function addTabButtonListener(index) {
      tabButtons[index].addEventListener('click', function (event) {
        event.preventDefault();
        openTabPanel(tabButtons[index].parentElement.getAttribute('data-tab-group'), event.target);
        event.target.classList.add('active');
        // register in GA
        window.ga && window.ga('send', 'event', 'tab switch', event.target.name);
      });
    }
    for (var i = 0; i < tabButtons.length; i++) {
      addTabButtonListener(i);
    }
  }

  setupTabPanel();
  window.setupTabPanel = setupTabPanel;

  $('#closeRHS').click(function () {
    var el = $(this);
    $('.rhs').toggleClass('closed');
    el.toggleClass('collapser-button-on');
  });
});

// Updates the position of the footer
KL_SDK.updateFooterStyle = debounce(function () {
  var footerHeight = $('.footer').height();
  var sidebar = $('.kl-sidenav');
  // firefox needs document.body, chrome needs document.documentElement
  var bodyHeight = Math.min(document.documentElement.scrollHeight, document.body.scrollHeight);
  var distanceFromBottom = bodyHeight - window.innerHeight - window.pageYOffset;
  if (distanceFromBottom < footerHeight) {
    sidebar.css('bottom', footerHeight - distanceFromBottom + 'px');
  } else {
    sidebar.css('bottom', '0');
  }
}, 250);
