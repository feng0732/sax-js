// A character reference names a specific character and must not be
// subjected to line-ending normalization: &#13; / &#xD; always yield a
// CR, even when written right next to literal CR/LF sequences that do
// get normalized. Also verify the result is independent of chunking.
// https://www.w3.org/TR/REC-xml/#sec-line-ends
var sax = require('../lib/sax')
var t = require('tap')

function collect(chunks, strict, opt) {
  var parser = sax.parser(strict, opt || {})
  var out = []
  parser.ontext = function (v) {
    out.push(['text', v])
  }
  parser.onattribute = function (a) {
    out.push(['attribute', a])
  }
  parser.onerror = function (er) {
    out.push(['error', er.message.split('\n')[0]])
    parser.resume()
  }
  chunks.forEach(function (chunk) {
    parser.write(chunk)
  })
  parser.close()
  return out
}

t.test('numeric CR references keep their CR in text', function (t) {
  var xml = '<r>a&#13;b&#xD;c&#xd;d</r>'
  var whole = collect([xml], true)
  t.same(
    whole.filter(function (e) {
      return e[0] === 'text'
    }),
    [['text', 'a\rb\rc\rd']]
  )
  for (var cut = 1; cut < xml.length; cut++) {
    t.same(collect([xml.slice(0, cut), xml.slice(cut)], true), whole)
  }
  t.end()
})

t.test(
  'referenced CR next to literal line breaks is preserved',
  function (t) {
    // literal CR/CRLF -> LF; the &#13; in the middle stays a CR.
    var xml = '<r>\r&#13;\r\n</r>'
    var whole = collect([xml], true)
    t.same(
      whole.filter(function (e) {
        return e[0] === 'text'
      }),
      [['text', '\n\r\n']]
    )
    for (var cut = 1; cut < xml.length; cut++) {
      t.same(collect([xml.slice(0, cut), xml.slice(cut)], true), whole)
    }
    t.end()
  }
)

t.test(
  'numeric CR references keep their CR in attribute values',
  function (t) {
    var xml = '<r a="x&#13;y" b="p&#xD;q"/>'
    var whole = collect([xml], true)
    t.same(
      whole.filter(function (e) {
        return e[0] === 'attribute'
      }),
      [
        ['attribute', { name: 'a', value: 'x\ry' }],
        ['attribute', { name: 'b', value: 'p\rq' }],
      ]
    )
    for (var cut = 1; cut < xml.length; cut++) {
      t.same(collect([xml.slice(0, cut), xml.slice(cut)], true), whole)
    }
    t.end()
  }
)

t.test('unparsed entity expansion is not re-normalized', function (t) {
  sax.ENTITIES.crref = '\r'
  var xml = '<r>a&crref;b</r>'
  var whole = collect([xml], true, { unparsedEntities: true })
  t.same(
    whole.filter(function (e) {
      return e[0] === 'text'
    }),
    [['text', 'a\rb']]
  )
  for (var cut = 1; cut < xml.length; cut++) {
    t.same(
      collect([xml.slice(0, cut), xml.slice(cut)], true, {
        unparsedEntities: true,
      }),
      whole
    )
  }
  delete sax.ENTITIES.crref
  t.end()
})
