//
//     Copyright © 2011-2024 Cambridge Intelligence Limited.
//     All rights reserved.
//
//     Sample Code
//
//!    Create nodes with custom shapes, multiple labels and advanced styles.

import { data, invertedNode } from './advancednodestyles-data.js';

let chart;

function highlightSelection(id) {
  // if the user hasn't clicked an item resize back to fit
  if (!id) {
    chart.foreground(() => true);
    return;
  }
  // if there is a clicked item set it to be foregrounded
  const clickedItem = chart.getItem(id);
  if (clickedItem) {
    chart.foreground(item => clickedItem.id === item.id);
  }
}

function formatPrintString(key, value) {
  const unicodeTable = {
    61447: 'fa-user',
    61713: 'fa-circle',
    '': 'fa-user',
    '': 'fa-random',
    '': 'fa-caret-down',
    '': 'fa-envelope',
    '': 'fa-circle',
    '': 'fa-code',
    '': 'fa-bug',
    '': 'fa-database',
    '': 'fa-hdd',
    '': 'fa-server',
    '': 'fa-desktop',
    '': 'fa-external-link-alt'
  };
  // Prints the getFontIcon code in a manner allowing the user to copy-paste it
  if (key === 'fi' && unicodeTable[value.t] != null) {
    return { t: `KeyLines.getFontIcon('${unicodeTable[value.t]}')`, c: value.c };
  }
  if (key === 'x' || key === 'y' || key === 'bg') {
    return undefined;
  }
  // prints the borderRadius array as a single value if all directions are set to the same value
  if (key === 'borderRadius') {
    const set = new Set(value);
    if (set.size === 1) {
      return value[0];
    }
  }
  return value;
}

// Formats the code snippets neatly in the display box on the right-hand side
function prettyPrint(id) {
  const item = chart.getItem(id);
  if (item) {
    const json = JSON.stringify(item, formatPrintString, 1);
    document.getElementById('display').innerHTML = json.replace(
      /"(t)":\s?"(KeyLines\.getFontIcon[^"]+)"/g,
      '"$1": $2',
    );
  } else {
    document.getElementById('display').innerHTML = 'No node selected';
  }
}

// Called when KeyLines is created
function initializeInteractions() {
  // Calls highlighting and pretty printing when a selection is made
  chart.on('selection-change', () => {
    const id = chart.selection()[0];
    highlightSelection(id);
    prettyPrint(id);
  });

  // Zoom the view to its original position when double-clicking the background
  chart.on('double-click', ({ id, preventDefault }) => {
    if (!chart.getItem(id)) {
      chart.zoom('fit', { animate: true, time: 500 });
    }
    // Default behaviour is to zoom in - we preventDefault to override this
    preventDefault();
  });

  // prevent nodes from being dragged
  chart.on('drag-start', ({ preventDefault, type }) => {
    if (type === 'node') {
      preventDefault();
    }
  });

  const nodeStyles = {
    normal: chart.getItem('t2'),
    inverted: invertedNode,
  }

  const labelButtons = {};
  function registerButton(itemId, labelIndex, onClick) {
    labelButtons[itemId] = labelButtons[itemId] || {};
    labelButtons[itemId][labelIndex] = { onClick };
  }
  chart.on('click', ({ id, subItem, preventDefault }) => {
    if (subItem.type === 'label') {
      const labelIndex = subItem.index;
      if (labelButtons[id] && labelButtons[id][labelIndex]) {
        labelButtons[id][labelIndex].onClick();
        prettyPrint(id);
        preventDefault();
      }
    }
  });
  function setHoveredState(node, labelIndex, isHovered) {
    const labels = node.t;
    if (isHovered) {
      // Midpoint of the two colours
      labels[labelIndex].fbc = '#9A9B9B';
    } else {
      labels[labelIndex].fbc = nodeStyles[styleInverted ? 'inverted' : 'normal'].t[labelIndex].fbc;
    }
    chart.setProperties({ id: node.id, t: labels });
  }
  let hoveredButton = null;

  chart.on('pointer-move', ({ id, subItem }) => {
    // Always clear any hovered button first if it still exists
    if (hoveredButton) {
      const node = chart.getItem(hoveredButton.id);
      if (node && node.t.length > hoveredButton.labelIndex) {
        setHoveredState(
          node,
          hoveredButton.labelIndex,
          false,
        );
      }
      hoveredButton = null;
    }
    if (subItem.type === 'label') {
      const labelIndex = subItem.index;
      if (labelButtons[id] && labelButtons[id][labelIndex]) {
        const node = chart.getItem(id);
        if (node && node.t.length > labelIndex) {
          setHoveredState(node, labelIndex, true);
          hoveredButton = { id, labelIndex };
        }
      }
    }
  });
  let styleInverted = false;

  registerButton('t2', 2, () => {
    styleInverted = !styleInverted;
    chart.setProperties(nodeStyles[styleInverted ? 'inverted' : 'normal']);
    hoveredButton = null;
  });
  registerButton('t2', 3, () => window.open('/stylingnodes.htm#advancedstyling', '_blank'),);
}

async function startKeyLines() {

  const options = {
    logo: { u: '' },
    handMode: true,
    selectionColour: '#FF9933',
    iconFontFamily: 'Font Awesome 5 Free Solid',
    overview: { icon: false },
    navigation: { shown: false },
    backColour: 'rgb(238,238,238)',
  };

  chart = await KeyLines.create({ container: 'klchart', options });
  await chart.load(data);
  await chart.zoom('fit');
  initializeInteractions();
}

function loadFontsAndStart() {
  WebFont.load({
    custom: {
      families: ['Font Awesome 5 Free Solid'],
    },
    google: {
      families: ['Raleway', 'Montserrat', 'Varela Round', 'Material Icons'],
    },
    active: startKeyLines,
    inactive: startKeyLines,
    timeout: 3000,
  });
}

window.addEventListener('DOMContentLoaded', loadFontsAndStart);
