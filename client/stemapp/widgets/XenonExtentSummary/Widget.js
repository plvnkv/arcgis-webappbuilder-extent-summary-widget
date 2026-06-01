define([
  'dojo/_base/declare',
  'dojo/_base/lang',
  'dojo/_base/array',
  'dojo/dom-construct',
  'dojo/dom-class',
  'dojo/on',
  'dojo/promise/all',
  'esri/tasks/query',
  'esri/tasks/QueryTask',
  'jimu/BaseWidget'
], function(
  declare,
  lang,
  array,
  domConstruct,
  domClass,
  on,
  all,
  Query,
  QueryTask,
  BaseWidget
) {
  return declare([BaseWidget], {
    baseClass: 'jimu-widget-xenon-extent-summary',
    name: 'XenonExtentSummary',

    postCreate: function() {
      this.inherited(arguments);
      this._maxFeaturesPerLayer = this.config && this.config.maxFeaturesPerLayer ?
        this.config.maxFeaturesPerLayer : 1000;
      this._filenamePrefix = this.config && this.config.filenamePrefix ?
        this.config.filenamePrefix : 'extent-summary';
    },

    startup: function() {
      this.inherited(arguments);
      this._setStatus(this.nls.readyStatus);
      this._refreshVisibleLayers();

      this.own(on(this.exportBtnNode, 'click', lang.hitch(this, this._onExportClick)));
    },

    onOpen: function() {
      this.inherited(arguments);
      this._refreshVisibleLayers();
    },

    onClose: function() {
      this.inherited(arguments);
    },

    destroy: function() {
      this.inherited(arguments);
    },

    _setStatus: function(message, isError) {
      if (!this.statusNode) {
        return;
      }

      this.statusNode.innerHTML = this._escapeHtml(message || '');
      if (isError) {
        domClass.add(this.statusNode, 'is-error');
      } else {
        domClass.remove(this.statusNode, 'is-error');
      }
    },

    _refreshVisibleLayers: function() {
      if (!this.layerListNode) {
        return;
      }

      this._visibleLayers = this._getVisibleFeatureLayers();
      domConstruct.empty(this.layerListNode);

      if (!this._visibleLayers.length) {
        domConstruct.create('div', {
          className: 'xenon-empty',
          innerHTML: this._escapeHtml(this.nls.noVisibleFeatureLayers)
        }, this.layerListNode);
        return;
      }

      array.forEach(this._visibleLayers, function(layerInfo, index) {
        var rowNode = domConstruct.create('label', {
          className: 'xenon-layer-row'
        }, this.layerListNode);

        var checkboxNode = domConstruct.create('input', {
          type: 'checkbox',
          className: 'xenon-layer-checkbox',
          checked: true,
          value: layerInfo.id,
          id: this.id + '_layer_' + index
        }, rowNode);

        domConstruct.create('span', {
          className: 'xenon-layer-name',
          innerHTML: this._escapeHtml(layerInfo.name || layerInfo.id)
        }, rowNode);

        this.own(on(checkboxNode, 'change', lang.hitch(this, function() {
          this._setStatus(this.nls.readyStatus);
        })));
      }, this);
    },

    _getVisibleFeatureLayers: function() {
      var layerIds = [];
      var dedupe = {};
      var visible = [];

      if (this.map && this.map.layerIds) {
        layerIds = layerIds.concat(this.map.layerIds);
      }
      if (this.map && this.map.graphicsLayerIds) {
        layerIds = layerIds.concat(this.map.graphicsLayerIds);
      }

      array.forEach(layerIds, function(layerId) {
        var layer;

        if (!layerId || dedupe[layerId]) {
          return;
        }

        dedupe[layerId] = true;
        layer = this.map.getLayer(layerId);
        if (!layer || !layer.visible) {
          return;
        }

        if (!layer.url || typeof layer.url !== 'string') {
          return;
        }

        if (layer.isTable) {
          return;
        }

        if (layer.declaredClass !== 'esri.layers.FeatureLayer' && !layer.type) {
          return;
        }

        visible.push({
          id: layerId,
          name: layer.name || layer.label || layer.title || layerId,
          layer: layer
        });
      }, this);

      return visible;
    },

    _getSelectedLayers: function() {
      var selectedIds = [];
      var selectedLayers = [];
      var checkboxes = this.layerListNode ? this.layerListNode.querySelectorAll('.xenon-layer-checkbox') : [];

      array.forEach(checkboxes, function(node) {
        if (node.checked) {
          selectedIds.push(node.value);
        }
      });

      array.forEach(this._visibleLayers || [], function(layerInfo) {
        if (selectedIds.indexOf(layerInfo.id) > -1) {
          selectedLayers.push(layerInfo);
        }
      });

      return selectedLayers;
    },

    _onExportClick: function() {
      var selectedLayers = this._getSelectedLayers();

      if (!this.map || !this.map.extent) {
        this._setStatus(this.nls.extentNotAvailable, true);
        return;
      }

      if (!selectedLayers.length) {
        this._setStatus(this.nls.selectAtLeastOneLayer, true);
        return;
      }

      this.exportBtnNode.disabled = true;
      this._setStatus(this.nls.generatingStatus);

      all(array.map(selectedLayers, function(layerInfo) {
        return this._queryLayer(layerInfo);
      }, this)).then(lang.hitch(this, function(results) {
        if (this.destroyed) {
          return;
        }

        this._downloadReport(results);
        this._setStatus(this.nls.generatedStatus);
      }), lang.hitch(this, function(error) {
        if (this.destroyed) {
          return;
        }

        this._setStatus((this.nls.failedStatus || 'Failed') + ': ' + (error && error.message ? error.message : ''), true);
      })).always(lang.hitch(this, function() {
        if (!this.destroyed && this.exportBtnNode) {
          this.exportBtnNode.disabled = false;
        }
      }));
    },

    _queryLayer: function(layerInfo) {
      var task = new QueryTask(layerInfo.layer.url);
      var countQuery = this._buildExtentQuery(layerInfo.layer, true);
      var featureQuery = this._buildExtentQuery(layerInfo.layer, false);

      return all([
        task.executeForCount(countQuery),
        task.execute(featureQuery)
      ]).then(lang.hitch(this, function(result) {
        var totalCount = result[0] || 0;
        var featureSet = result[1] || { features: [], fields: [] };
        var features = featureSet.features || [];

        return {
          id: layerInfo.id,
          name: layerInfo.name,
          totalCount: totalCount,
          fields: this._resolveFields(featureSet, features),
          features: features,
          truncated: totalCount > features.length
        };
      }), lang.hitch(this, function(error) {
        return {
          id: layerInfo.id,
          name: layerInfo.name,
          totalCount: 0,
          fields: [],
          features: [],
          error: (error && error.message) || this.nls.queryError
        };
      }));
    },

    _buildExtentQuery: function(layer, countOnly) {
      var query = new Query();

      query.geometry = this.map.extent;
      query.spatialRelationship = Query.SPATIAL_REL_INTERSECTS;
      query.returnGeometry = false;
      query.where = layer && layer.definitionExpression ? layer.definitionExpression : '1=1';

      if (!countOnly) {
        query.outFields = ['*'];
        query.num = this._maxFeaturesPerLayer;
      }

      return query;
    },

    _resolveFields: function(featureSet, features) {
      var names = [];

      if (featureSet && featureSet.fields && featureSet.fields.length) {
        names = array.map(featureSet.fields, function(field) {
          return field.name;
        });
      }

      if (!names.length && features && features.length && features[0].attributes) {
        for (var key in features[0].attributes) {
          if (features[0].attributes.hasOwnProperty(key)) {
            names.push(key);
          }
        }
      }

      return names;
    },

    _downloadReport: function(layerResults) {
      var htmlContent = this._buildWordHtml(layerResults || []);
      var blob = new Blob(['\ufeff', htmlContent], {
        type: 'application/msword;charset=utf-8'
      });
      var timestamp = new Date().toISOString().replace(/[\:\.]/g, '-');
      var filename = this._filenamePrefix + '-' + timestamp + '.doc';

      if (window.navigator && window.navigator.msSaveOrOpenBlob) {
        window.navigator.msSaveOrOpenBlob(blob, filename);
        return;
      }

      var url = window.URL.createObjectURL(blob);
      var link = domConstruct.create('a', {
        href: url,
        download: filename
      }, this.domNode);

      link.click();
      domConstruct.destroy(link);
      window.URL.revokeObjectURL(url);
    },

    _buildWordHtml: function(layerResults) {
      var sections = [];
      var generatedAt = new Date().toLocaleString();

      sections.push('<html><head><meta charset="utf-8" />');
      sections.push('<style>');
      sections.push('body{font-family:Segoe UI,Arial,sans-serif;font-size:11pt;color:#222;}');
      sections.push('h1,h2,h3{margin:12px 0 8px;}');
      sections.push('table{border-collapse:collapse;width:100%;margin:8px 0 16px;}');
      sections.push('th,td{border:1px solid #cfcfcf;padding:4px 6px;vertical-align:top;}');
      sections.push('th{background:#f2f2f2;font-weight:600;}');
      sections.push('.muted{color:#666;font-style:italic;}');
      sections.push('</style></head><body>');

      sections.push('<h1>' + this._escapeHtml(this.nls.reportTitle) + '</h1>');
      sections.push('<div>' + this._escapeHtml(this.nls.generatedAt) + ': ' + this._escapeHtml(generatedAt) + '</div>');
      sections.push('<h2>' + this._escapeHtml(this.nls.summarySectionTitle) + '</h2>');
      sections.push('<table><thead><tr>');
      sections.push('<th>' + this._escapeHtml(this.nls.layerColumn) + '</th>');
      sections.push('<th>' + this._escapeHtml(this.nls.countColumn) + '</th>');
      sections.push('</tr></thead><tbody>');

      array.forEach(layerResults, function(layerResult) {
        sections.push('<tr>');
        sections.push('<td>' + this._escapeHtml(layerResult.name || layerResult.id) + '</td>');
        sections.push('<td>' + this._escapeHtml(String(layerResult.totalCount || 0)) + '</td>');
        sections.push('</tr>');
      }, this);

      sections.push('</tbody></table>');

      array.forEach(layerResults, function(layerResult) {
        sections.push('<h2>' + this._escapeHtml(this.nls.attributesSectionTitle) + ': ' +
          this._escapeHtml(layerResult.name || layerResult.id) + '</h2>');

        if (layerResult.error) {
          sections.push('<div class="muted">' + this._escapeHtml(this.nls.layerErrorPrefix) + ': ' +
            this._escapeHtml(layerResult.error) + '</div>');
          return;
        }

        if (layerResult.truncated) {
          sections.push('<div class="muted">' + this._escapeHtml(this.nls.truncatedNotice) + ' ' +
            this._escapeHtml(String(this._maxFeaturesPerLayer)) + '</div>');
        }

        if (!layerResult.features || !layerResult.features.length) {
          sections.push('<div class="muted">' + this._escapeHtml(this.nls.noFeaturesForLayer) + '</div>');
          return;
        }

        sections.push('<table><thead><tr>');
        array.forEach(layerResult.fields, function(fieldName) {
          sections.push('<th>' + this._escapeHtml(fieldName) + '</th>');
        }, this);
        sections.push('</tr></thead><tbody>');

        array.forEach(layerResult.features, function(feature) {
          sections.push('<tr>');
          array.forEach(layerResult.fields, function(fieldName) {
            sections.push('<td>' + this._escapeHtml(this._formatValue(feature.attributes[fieldName])) + '</td>');
          }, this);
          sections.push('</tr>');
        }, this);

        sections.push('</tbody></table>');
      }, this);

      sections.push('</body></html>');

      return sections.join('');
    },

    _formatValue: function(value) {
      if (value === null || value === undefined) {
        return '';
      }

      if (value instanceof Date) {
        return value.toLocaleString();
      }

      if (typeof value === 'object') {
        try {
          return JSON.stringify(value);
        } catch (e) {
          return String(value);
        }
      }

      return String(value);
    },

    _escapeHtml: function(value) {
      return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }
  });
});
