import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {entityQuery, ENTITY_SPECS} from '../../integrations/bridges/quickbooks/mirror-backfill.mjs';

const spec = (qbo) => ENTITY_SPECS.find((s) => s.qbo === qbo);

// QBO name-list queries return only active rows unless the query asks for both (Intuit query docs).
// The live mirror held 0 inactive customers, vendors and accounts on 2026-12-16 (docs/132).
test('name-list entities ask QBO for active and inactive rows', () => {
  for (const name of ['Account', 'Customer', 'Vendor', 'Class']) {
    assert.equal(
      entityQuery(spec(name), 1, 100),
      `select * from ${name} where Active in (true, false) startposition 1 maxresults 100`,
    );
  }
});

test('transaction entities keep the plain paged query', () => {
  assert.equal(entityQuery(spec('Invoice'), 101, 100), 'select * from Invoice startposition 101 maxresults 100');
  assert.equal(entityQuery(spec('Bill'), 1, 50), 'select * from Bill startposition 1 maxresults 50');
});

test('every query is a read: select only', () => {
  for (const s of ENTITY_SPECS.filter((x) => x.kind === 'query')) {
    assert.match(entityQuery(s, 1, 100), /^select /);
  }
});

// QBO grammar puts where before orderby; main's stable paging (orderby Id) must keep the filter.
test('ordered paging keeps the active filter, where before orderby', () => {
  assert.equal(
    entityQuery(spec('Vendor'), 1, 100, ' orderby Id'),
    'select * from Vendor where Active in (true, false) orderby Id startposition 1 maxresults 100',
  );
  assert.equal(
    entityQuery(spec('Invoice'), 1, 100, ' orderby Id'),
    'select * from Invoice orderby Id startposition 1 maxresults 100',
  );
});
