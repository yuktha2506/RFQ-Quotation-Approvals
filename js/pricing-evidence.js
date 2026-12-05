(function () {
  'use strict';
  var target = document.getElementById('workbookPricingEvidenceBody');
  if (!target) return;
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  fetch('templates/workbook-rate-evidence.json', { credentials: 'same-origin', cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw Error('Workbook observations could not be loaded.'); return r.json(); })
    .then(function (data) {
      var rows = (data.observations || []).map(function (item) {
        var values = item.values && item.values.length ? item.values.map(function (v) {
          return '<div><b>' + esc(v.value) + (v.unit ? ' ' + esc(v.unit) : '') + '</b><div class="note">' + esc(v.source) + '</div></div>';
        }).join('') : '<span class="note">No matching value found in either workbook.</span>';
        return '<tr><td><code>' + esc(item.key) + '</code></td><td>' + esc(item.label) + '</td><td>' + values + '</td><td>' + esc(item.status) + '</td></tr>';
      }).join('');
      target.innerHTML = '<p class="note">Sources: ' + (data.sources || []).map(esc).join(' · ') + '</p><table><thead><tr><th>Parameter / key</th><th>Value type</th><th>Observed value and source</th><th>Finding</th></tr></thead><tbody>' + rows + '</tbody></table>';
    })
    .catch(function (error) { target.innerHTML = '<p class="note">' + esc(error.message) + '</p>'; });
})();
