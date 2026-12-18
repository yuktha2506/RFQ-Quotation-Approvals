/* Units (branches) of Micro Tech CNC: one list for the browser and the server (server-units.js).
   A record belongs to one or more units ("UNIT 1 & 4" = Unit 1 and Unit 4); a record with no unit is "not assigned". */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RFQ_UNITS = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var LIST = ['UNIT 1', 'UNIT 2', 'UNIT 2A', 'UNIT 3', 'UNIT 4', 'ADDITIVE MFG'];
  var LABEL = { 'UNIT 1': 'Unit 1', 'UNIT 2': 'Unit 2', 'UNIT 2A': 'Unit 2A', 'UNIT 3': 'Unit 3', 'UNIT 4': 'Unit 4', 'ADDITIVE MFG': 'AF · Additive Mfg' };
  // "U1", "Unit-1", "unit 2a", "AF", "Additive manufacturing" -> the code in LIST
  function canon(v) {
    var t = String(v == null ? '' : v).toUpperCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t || t === 'UNASSIGNED' || t === 'ALL' || t === 'ALL UNITS') return '';
    if (t === 'AF' || t === 'AM' || /^ADDITIVE/.test(t)) return 'ADDITIVE MFG';
    var m = t.match(/^(?:UNIT|U)\s*(\d+)\s*([A-Z]?)$/);
    if (m) return 'UNIT ' + m[1] + m[2];
    return t;
  }
  // every unit named in a value: "UNIT 1 & 4", "Unit 1, Unit 3", "U1/U2" -> ["UNIT 1", "UNIT 4"]
  function unitsOf(v) {
    if (Array.isArray(v)) return v.map(canon).filter(Boolean);
    var t = String(v == null ? '' : v).toUpperCase().trim(); if (!t) return [];
    var parts = t.split(/\s*(?:&|,|\/|\+|\bAND\b)\s*/), out = [], last = '';
    parts.forEach(function (p) {
      if (!p) return;
      if (/^\d+[A-Z]?$/.test(p) && last) p = 'UNIT ' + p;          // "UNIT 1 & 4": the 4 is Unit 4
      var c = canon(p); if (c && out.indexOf(c) < 0) out.push(c);
      if (/^UNIT /.test(c)) last = c;
    });
    return out;
  }
  function label(v) { var c = canon(v); return LABEL[c] || (c ? c.charAt(0) + c.slice(1).toLowerCase() : 'Not assigned'); }
  return { LIST: LIST, canon: canon, unitsOf: unitsOf, label: label, COOKIE: 'rfq_unit' };
}));
