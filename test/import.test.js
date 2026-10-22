const test = require('node:test');
const assert = require('node:assert/strict');
const { parseInput, parseCompanyInput, isExcluded } = require('../src/import');

function zip(entries) {
  const local = [], central = []; let offset = 0;
  for (const [filename, value] of Object.entries(entries)) {
    const name = Buffer.from(filename), data = Buffer.from(value);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    local.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const centralSize = central.reduce((sum, b) => sum + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('CSV-Import liest URL und Firmenattribute', () => {
  const csv = 'URL;Unternehmen;Branche;Unternehmensgröße;Umsatz\nhttps://beispiel.de;Beispiel GmbH;Handel;80;1000000';
  const rows = parseInput({ filename: 'firmen.csv', content: Buffer.from(csv).toString('base64') });
  assert.deepEqual(rows, [{ url: 'https://beispiel.de', name: 'Beispiel GmbH', industry: 'Handel', size: '80', revenue: '1000000' }]);
});

test('XLSX- und DOCX-Import lesen Office-Dateien ohne Abhängigkeiten', () => {
  const xlsx = zip({
    'xl/sharedStrings.xml': '<sst><si><t>URL</t></si><si><t>Branche</t></si><si><t>Handel</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2"><v>https://firma.de</v></c><c r="B2" t="s"><v>2</v></c></row></sheetData></worksheet>'
  });
  assert.equal(parseInput({ filename: 'firmen.xlsx', content: xlsx.toString('base64') })[0].industry, 'Handel');
  const docx = zip({
    'word/document.xml': '<w:document><w:t>https://firma.at</w:t></w:document>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Target="https://firma.ch"/></Relationships>'
  });
  assert.deepEqual(parseInput({ filename: 'firmen.docx', content: docx.toString('base64') }).map(x => x.url).sort(), ['https://firma.at', 'https://firma.ch']);
});

test('Negativliste behandelt Domain, Subdomain und Pfad', () => {
  assert.equal(isExcluded('https://shop.beispiel.de', [{ rule: 'beispiel.de' }]), true);
  assert.equal(isExcluded('https://beispiel.de', [{ rule: '*.beispiel.de' }]), false);
  assert.equal(isExcluded('https://shop.beispiel.de', [{ rule: '*.beispiel.de' }]), true);
  assert.equal(isExcluded('https://andere.de', [{ rule: 'beispiel.de' }]), false);
});

test('Firmenimport liest Namen ohne URL und übernimmt optionale Ortsdaten', () => {
  const csv = 'Unternehmen;Land;Ort;Branche\nBFI Wien;Österreich;Wien;Bildung\nSiemens AG;Deutschland;München;Technik\nBFI Wien;Österreich;Wien;Bildung';
  const rows = parseCompanyInput({ filename: 'firmen.csv', content: Buffer.from(csv).toString('base64') });
  assert.deepEqual(rows, [
    { name: 'BFI Wien', url: null, country: 'AT', city: 'Wien', industry: 'Bildung' },
    { name: 'Siemens AG', url: null, country: 'DE', city: 'München', industry: 'Technik' }
  ]);
  assert.equal(parseCompanyInput({ text: 'Beispiel GmbH\nMuster AG' }).length, 2);
  assert.equal(parseCompanyInput({ filename: 'firmen.json', content: Buffer.from(JSON.stringify({ companies: [{ companyName: 'Test GmbH' }] })).toString('base64') })[0].name, 'Test GmbH');
});

test('Firmenimport liest XLSX- und DOCX-Firmennamen', () => {
  const xlsx = zip({
    'xl/sharedStrings.xml': '<sst><si><t>Unternehmen</t></si><si><t>Land</t></si><si><t>Alpen GmbH</t></si><si><t>AT</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row></sheetData></worksheet>'
  });
  assert.equal(parseCompanyInput({ filename: 'firmen.xlsx', content: xlsx.toString('base64') })[0].name, 'Alpen GmbH');
  const docx = zip({ 'word/document.xml': '<w:document><w:p><w:r><w:t>Alpen GmbH</w:t></w:r></w:p><w:p><w:r><w:t>Wien AG</w:t></w:r></w:p></w:document>' });
  assert.deepEqual(parseCompanyInput({ filename: 'firmen.docx', content: docx.toString('base64') }).map(item => item.name), ['Alpen GmbH', 'Wien AG']);
});
