// XML 2.11 End-of-Line Handling: CR and CRLF must both be normalized to
// LF before parsing, regardless of how the stream is split into writes.
// https://www.w3.org/TR/REC-xml/#sec-line-ends
var sax = require('../lib/sax')
var t = require('tap')

// Collect every text/cdata/attribute payload a parser produces.
function collect(strict, chunks, opt) {
  var parser = sax.parser(strict, opt || {})
  var out = []
  parser.ontext = function (v) {
    out.push(['text', v])
  }
  parser.oncdata = function (v) {
    out.push(['cdata', v])
  }
  parser.onattribute = function (a) {
    out.push(['attribute', a.name + '=' + a.value])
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

// Parse the same document at every possible 1-char split point and assert
// the result matches the single-chunk (whole normalized document) parse.
// Empty writes are sprinkled in to prove they are true no-ops.
function assertSplitInvariant(t, strict, xml, opt) {
  var whole = collect(strict, [xml], opt)
  for (var cut = 1; cut < xml.length; cut++) {
    var split = collect(
      strict,
      ['', xml.slice(0, cut), '', xml.slice(cut), ''],
      opt
    )
    t.same(
      split,
      whole,
      'split at ' + cut + ' matches whole-document parse'
    )
  }
  return whole
}

t.test('text nodes: CR, LF and CRLF all normalize to LF', function (t) {
  var xml = '<r>a\rb\nc\r\nd\r\re\nf</r>'
  var whole = assertSplitInvariant(t, true, xml)
  t.same(
    whole.filter(function (e) {
      return e[0] === 'text'
    }),
    [['text', 'a\nb\nc\nd\n\ne\nf']]
  )
  t.end()
})

t.test(
  'normalization matches the normalized whole document',
  function (t) {
    var xml = '<r>line1\r\nline2\rline3\nline4</r>'
    var normalized = xml.replace(/\r\n?/g, '\n')
    var whole = collect(true, [xml])
    var reference = collect(true, [normalized])
    t.same(whole, reference)
    t.end()
  }
)

t.test(
  'attribute values normalize identically at every split',
  function (t) {
    var xml = '<r a="x\r\ny" b=\'p\rq\' c="l\nm"></r>'
    var whole = assertSplitInvariant(t, true, xml)
    t.same(
      whole.filter(function (e) {
        return e[0] === 'attribute'
      }),
      [
        ['attribute', 'a=x\ny'],
        ['attribute', 'b=p\nq'],
        ['attribute', 'c=l\nm'],
      ]
    )
    t.end()
  }
)

t.test('CDATA sections normalize at every split too', function (t) {
  var xml = '<r><![CDATA[one\r\ntwo\rthree\nfour]]></r>'
  var whole = assertSplitInvariant(t, true, xml)
  t.same(
    whole.filter(function (e) {
      return e[0] === 'cdata'
    }),
    [['cdata', 'one\ntwo\nthree\nfour']]
  )
  t.end()
})

t.test('loose mode gets the same normalization', function (t) {
  var xml = '<R>a\r\nb\rc</R>'
  var whole = assertSplitInvariant(t, false, xml)
  t.same(
    whole.filter(function (e) {
      return e[0] === 'text'
    }),
    [['text', 'a\nb\nc']]
  )
  t.end()
})

t.test(
  'CR held back across writes never accumulates the prefix',
  function (t) {
    var parser = sax.parser(true)
    var text = ''
    parser.ontext = function (v) {
      text += v
    }
    parser.write('<r>')
    // A CR ending each write must only retain the single pending char;
    // feed many CR-terminated chunks and confirm the output and state.
    for (var k = 0; k < 100; k++) {
      parser.write('x\r')
      // The only retained input is the one-char pending tail, never a prefix.
      t.equal(parser.pendingCR, true)
      parser.write('\n')
      t.equal(parser.pendingCR, false)
    }
    parser.write('</r>')
    parser.close()
    t.equal(text, new Array(101).join('x\n'))
    t.equal(parser.pendingCR, false)
    t.end()
  }
)

t.test('dangling CR at end of input is still a line break', function (t) {
  var whole = collect(true, ['<r>a\r</r>'])
  t.same(
    whole.filter(function (e) {
      return e[0] === 'text'
    }),
    [['text', 'a\n']]
  )
  var split = collect(true, ['<r>a', '\r</r>'])
  t.same(split, whole)
  var split2 = collect(true, ['<r>a\r', '</r>'])
  t.same(split2, whole)
  t.end()
})

t.test('position tracking stays input-accurate', function (t) {
  var xml = '<r>ab\r\ncd\ref</r>'
  var whole = assertSplitInvariant(t, true, xml)
  var parser = sax.parser(true)
  var positions = []
  parser.onclosetag = function () {
    positions.push([parser.line, parser.column, parser.position])
  }
  parser.write(xml).close()
  // two line breaks (one CRLF, one lone CR): end on line 2; position
  // still counts every input character including the CR.
  t.same(positions, [[2, 6, 15]])
  t.end()
})

t.test('random chunking of many line-ending patterns', function (t) {
  var docs = [
    '<r>\r</r>',
    '<r>\r\n</r>',
    '<r>a\r\r\nb\nc\r\rd\r\ne</r>',
    '<r x="1\r2\n3\r\n4">t\r\nt</r>',
    '<r><![CDATA[x\r\ny\r]]></r>',
    '<r>before\r\nmid\rafter</r>',
  ]
  // Deterministic PRNG so the fuzz run is reproducible.
  var seed = 0x2f6e2b1
  function rand() {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  docs.forEach(function (xml) {
    var reference = collect(true, [xml.replace(/\r\n?/g, '\n')])
    for (var trial = 0; trial < 200; trial++) {
      var chunks = []
      var at = 0
      while (at < xml.length) {
        // occasionally insert an empty write
        if (rand() < 0.1) {
          chunks.push('')
        }
        var step = 1 + Math.floor(rand() * 4)
        chunks.push(xml.slice(at, at + step))
        at += step
      }
      t.same(collect(true, chunks), reference)
    }
  })
  t.end()
})
