// xml:space scoped whitespace semantics.
//
// xml:space="preserve" suppresses the trim/normalize text options for
// character data in the scope of the element; xml:space="default"
// restores the configured behavior.  Scopes inherit, can be overridden,
// and are restored when the declaring element closes.
var t = require('tap')
var sax = require('../lib/sax')
var test = require(__dirname).test

test({
  strict: true,
  opt: { trim: true, normalize: true },
  xml:
    '<root xml:space="preserve">  <a>  x\n y  </a>  ' +
    '<b xml:space="default">  z\n z  </b>  tail  </root>',
  expect: [
    ['opentagstart', { name: 'root', attributes: {} }],
    ['attribute', { name: 'xml:space', value: 'preserve' }],
    [
      'opentag',
      {
        name: 'root',
        attributes: { 'xml:space': 'preserve' },
        isSelfClosing: false,
        xmlSpace: 'preserve',
      },
    ],
    ['text', '  '],
    ['opentagstart', { name: 'a', attributes: {} }],
    [
      'opentag',
      {
        name: 'a',
        attributes: {},
        isSelfClosing: false,
        xmlSpace: 'preserve',
      },
    ],
    // inherited preserve: whitespace kept verbatim
    ['text', '  x\n y  '],
    ['closetag', 'a'],
    ['text', '  '],
    ['opentagstart', { name: 'b', attributes: {} }],
    ['attribute', { name: 'xml:space', value: 'default' }],
    [
      'opentag',
      {
        name: 'b',
        attributes: { 'xml:space': 'default' },
        isSelfClosing: false,
        xmlSpace: 'default',
      },
    ],
    // default: configured trim/normalize options apply again
    ['text', 'z z'],
    ['closetag', 'b'],
    // back in the preserve scope of root
    ['text', '  tail  '],
    ['closetag', 'root'],
  ],
})

// documents without any xml:space declaration are unaffected
test({
  strict: true,
  opt: { trim: true, normalize: true },
  xml: '<root>  <a>  x\n y  </a>  </root>',
  expect: [
    ['opentagstart', { name: 'root', attributes: {} }],
    ['opentag', { name: 'root', attributes: {}, isSelfClosing: false }],
    ['opentagstart', { name: 'a', attributes: {} }],
    ['opentag', { name: 'a', attributes: {}, isSelfClosing: false }],
    ['text', 'x y'],
    ['closetag', 'a'],
    ['closetag', 'root'],
  ],
})

// works together with the xmlns option
test({
  strict: true,
  opt: { trim: true, xmlns: true },
  xml: '<root xml:space="preserve">  <a>  x  </a>  </root>',
  expect: [
    ['opentagstart', { name: 'root', attributes: {}, ns: {} }],
    [
      'attribute',
      {
        name: 'xml:space',
        value: 'preserve',
        prefix: 'xml',
        local: 'space',
        uri: 'http://www.w3.org/XML/1998/namespace',
      },
    ],
    [
      'opentag',
      {
        name: 'root',
        attributes: {
          'xml:space': {
            name: 'xml:space',
            value: 'preserve',
            prefix: 'xml',
            local: 'space',
            uri: 'http://www.w3.org/XML/1998/namespace',
          },
        },
        prefix: '',
        local: 'root',
        uri: '',
        ns: {},
        isSelfClosing: false,
        xmlSpace: 'preserve',
      },
    ],
    ['text', '  '],
    ['opentagstart', { name: 'a', attributes: {}, ns: {} }],
    [
      'opentag',
      {
        name: 'a',
        attributes: {},
        prefix: '',
        local: 'a',
        uri: '',
        ns: {},
        isSelfClosing: false,
        xmlSpace: 'preserve',
      },
    ],
    ['text', '  x  '],
    ['closetag', 'a'],
    ['text', '  '],
    ['closetag', 'root'],
  ],
})

// invalid values are an error in strict mode
test({
  strict: true,
  opt: { trim: true },
  xml: '<root xml:space="keep"> x </root>',
  expect: [
    ['opentagstart', { name: 'root', attributes: {} }],
    [
      'error',
      'Invalid xml:space value: "keep"\nLine: 0\nColumn: 22\nChar: "',
    ],
    ['attribute', { name: 'xml:space', value: 'keep' }],
    [
      'opentag',
      {
        name: 'root',
        attributes: { 'xml:space': 'keep' },
        isSelfClosing: false,
      },
    ],
    ['text', 'x'],
    ['closetag', 'root'],
  ],
})

// any chunking of the input must deliver the same logical text
t.test('chunked delivery', function (t) {
  var xml =
    '<root xml:space="preserve">  <a>  x\n y  </a>  ' +
    '<b xml:space="default">  z  </b>  tail  </root>'
  var opt = { trim: true, normalize: true }

  function collect(chunks) {
    var parser = sax.parser(true, {
      trim: opt.trim,
      normalize: opt.normalize,
    })
    var texts = []
    parser.ontext = function (text) {
      texts.push(text)
    }
    chunks.forEach(function (chunk) {
      parser.write(chunk)
    })
    parser.close()
    return texts
  }

  var whole = collect([xml])
  t.same(whole, ['  ', '  x\n y  ', '  ', 'z', '  tail  '])

  // one character at a time
  var chars = collect(xml.split(''))
  t.same(chars, whole, 'char-by-char writes deliver the same text')

  // random chunk sizes
  var chunks = []
  for (var i = 0; i < xml.length; i += 7) {
    chunks.push(xml.slice(i, i + 7))
  }
  t.same(collect(chunks), whole, 'fixed-size chunks deliver the same text')
  t.end()
})

// self-closing elements and deeply nested scopes
t.test('nested scope restore', function (t) {
  var parser = sax.parser(true, { trim: true })
  var texts = []
  parser.ontext = function (text) {
    texts.push(text)
  }
  parser.write(
    '<a xml:space="preserve"><b xml:space="default"><c xml:space="preserve">' +
      '  x  </c>  y  </b>  z  </a>'
  )
  parser.close()
  t.same(texts, ['  x  ', 'y', '  z  '])
  t.end()
})
