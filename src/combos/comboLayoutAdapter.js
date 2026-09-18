/**
 * Adapts combo layout requests to the ordinary layout dispatcher.
 *
 * Artifact provenance (13310–13325): `ix` -> `createComboLayoutAdapter`.
 */

import { createGraphAnalysis } from '../graph-analysis/graphAnalysis.js';
import { nullEventBus } from '../core/events.js';
import { nullHandlerRegistry } from '../core/handlerRegistry.js';
import { createLayoutDispatcher } from '../layout/infra/layoutDispatcher.js';

/**
 * Builds the event-silent layout adapter used by combo layout orchestration.
 * Graph analysis is request-local and lazy, then shared by structure extraction
 * and the selected layout driver.
 *
 * @param {string} comboShape open-combo shape supplied to structure extraction
 * @returns {{layout: Function}}
 */
export function createComboLayoutAdapter(comboShape) {
  const dispatcher = createLayoutDispatcher(nullEventBus, nullHandlerRegistry);

  function prepare(nodes, links, options, comboMode, aggregateLinks) {
    let analysis = null;
    function getGraphAnalysis() {
      if (analysis === null) {
        analysis = createGraphAnalysis(nodes, links, nullEventBus, nullHandlerRegistry);
      }
      return analysis;
    }

    return {
      getGraphAnalysis,
      structure: dispatcher.extractStructure(
        nodes,
        links,
        getGraphAnalysis,
        { fixed: options.fixed || [], openComboShape: comboShape },
        comboMode,
        aggregateLinks,
      ),
    };
  }

  function layout(
    name,
    nodes,
    _nodeWidgets,
    links,
    sizes,
    options,
    comboMode,
    aggregateLinks,
    onComplete,
    engineOptions,
  ) {
    const { structure, getGraphAnalysis } = prepare(
      nodes, links, options, comboMode, aggregateLinks,
    );
    dispatcher.layout(
      name, structure, getGraphAnalysis, sizes, options, onComplete, engineOptions,
    );
  }

  return { layout };
}
