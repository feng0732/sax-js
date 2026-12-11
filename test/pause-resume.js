var t = require('tap')
var sax = require('../lib/sax')
var Readable = require('stream').Readable

// JSON-safe snapshot of an event argument so paused and reference runs
// can be compared exactly (including Error messages and namespace objects).
function snapshot(v) {
  if (v === undefined) return null
  if (v instanceof Error) return { __error: v.message }
  return JSON.parse(
    JSON.stringify(v, function (_key, val) {
      if (val instanceof Error) return { __error: val.message }
      return val
    })
  )
}

var RICH_DOC =
  '<?xml version="1.0" encoding="UTF-8"?>' +
  '<!DOCTYPE root [ <!ENTITY note "hello entity"> ]>' +
  '<!-- a comment -->' +
  '<root xmlns="http://example.com/default" xmlns:a="http://example.com/a" ' +
  'id="42" a:k="v">' +
  '<child attr="x">text &amp; more</child>' +
  '<![CDATA[<cdata>&amp;]]>' +
  '<?pi target data?>' +
  '<self-close/>' +
  '</root>'

var SCRIPT_DOC =
  '<html><script>var a = 1 < 2 && b > 0;</script><p>ok</p></html>'

// Run a document through a fresh parser, recording every event together
// with the parser position at delivery time. `strategy(p, ev, data, log)`
// may call p.pause(). The returned controller can drain parked runs.
function record(doc, options, strategy) {
  var parser = sax.parser(
    options && options.strict,
    options && options.opt
  )
  var log = []
  sax.EVENTS.forEach(function (ev) {
    parser['on' + ev] = function (data) {
      log.push([
        ev,
        snapshot(data),
        parser.line,
        parser.column,
        parser.position,
      ])
      if (strategy) strategy(parser, ev, data, log)
    }
  })
  parser.write(doc)
  return {
    parser: parser,
    log: log,
    drain: function () {
      var cycles = 0
      while (parser.paused) {
        parser.resume()
        cycles++
        if (cycles > 1000000) throw new Error('pause/resume drain stuck')
      }
      return cycles
    },
    closeAndDrain: function () {
      parser.close()
      return this.drain()
    },
  }
}

t.test('pause/resume API surface', function (t) {
  var parser = sax.parser(true)
  t.equal(typeof parser.pause, 'function', 'parser.pause is a function')
  t.equal(typeof parser.resume, 'function', 'parser.resume is a function')
  t.equal(
    typeof parser.continue,
    'function',
    'parser.continue alias exists'
  )
  t.equal(parser.pause(), parser, 'pause() is chainable')
  t.equal(parser.resume(), parser, 'resume() is chainable')
  t.equal(parser.continue(), parser, 'continue() is chainable')

  var stream = sax.createStream()
  t.equal(typeof stream.pause, 'function', 'stream.pause is a function')
  t.equal(typeof stream.resume, 'function', 'stream.resume is a function')
  t.equal(
    typeof stream.continue,
    'function',
    'stream.continue alias exists'
  )
  t.equal(stream.pause(), stream, 'stream.pause() is chainable')
  t.equal(stream.resume(), stream, 'stream.resume() is chainable')
  t.end()
})

t.test(
  'pausing after every event reproduces the unpaused stream exactly',
  function (t) {
    var reference = record(RICH_DOC, {
      strict: true,
      opt: { xmlns: true },
    })
    var docEventCount = reference.log.length
    reference.closeAndDrain()

    var paused = record(
      RICH_DOC,
      { strict: true, opt: { xmlns: true } },
      function (parser) {
        parser.pause()
      }
    )

    // The big write returns after the very first delivered event.
    t.equal(
      paused.log.length,
      1,
      'only the first event was delivered before parking'
    )
    t.equal(paused.parser.paused, true, 'parser reports paused')

    var cycles = paused.drain()
    t.equal(paused.parser.paused, false, 'fully drained after resume loop')
    // One resume advances past each parked event; the final resume completes
    // the chunk generator.
    t.equal(cycles, docEventCount, 'one resume cycle per document event')
    paused.closeAndDrain()

    t.strictSame(
      paused.log,
      reference.log,
      'event names, arguments and positions are identical with pause-after-each'
    )
    t.equal(
      paused.log.length,
      reference.log.length,
      'same number of events, none lost or repeated'
    )

    // Same guarantee in loose (HTML) mode, including the <script> state.
    var refLoose = record(SCRIPT_DOC, { strict: false })
    refLoose.closeAndDrain()
    var pauLoose = record(
      SCRIPT_DOC,
      { strict: false },
      function (parser) {
        parser.pause()
      }
    )
    pauLoose.drain()
    pauLoose.closeAndDrain()
    t.strictSame(
      pauLoose.log,
      refLoose.log,
      'loose-mode script document identical'
    )
    t.end()
  }
)

t.test(
  'pause at one event stops delivery until a single resume',
  function (t) {
    var reference = record(RICH_DOC, {
      strict: true,
      opt: { xmlns: true },
    })
    reference.closeAndDrain()

    var pauseIndex = -1
    var controlled = record(
      RICH_DOC,
      { strict: true, opt: { xmlns: true } },
      function (parser, ev, data, log) {
        if (
          ev === 'opentag' &&
          data &&
          data.name === 'child' &&
          pauseIndex === -1
        ) {
          pauseIndex = log.length - 1
          parser.pause()
        }
      }
    )

    t.equal(controlled.parser.paused, true)
    t.equal(
      controlled.log.length,
      pauseIndex + 1,
      'stopped right after the child opentag'
    )
    t.equal(controlled.log[pauseIndex][0], 'opentag')
    t.equal(controlled.log[pauseIndex][1].name, 'child')

    // No further event has been delivered while parked.
    var frozen = controlled.log.length
    controlled.parser.resume()
    t.equal(
      controlled.parser.paused,
      false,
      'one resume drains the rest (no re-pause requested)'
    )
    controlled.closeAndDrain()
    t.equal(
      controlled.log.length,
      reference.log.length,
      'no events missing or duplicated'
    )
    t.strictSame(
      controlled.log,
      reference.log,
      'stream identical to unpaused parse'
    )
    t.equal(
      controlled.log.length - frozen > 0,
      true,
      'events continued after resume'
    )
    t.end()
  }
)

t.test(
  'pause armed before write takes effect after the first event',
  function (t) {
    var parser = sax.parser(true, { xmlns: true })
    var names = []
    sax.EVENTS.forEach(function (ev) {
      parser['on' + ev] = function () {
        names.push(ev)
      }
    })
    parser.pause()
    parser.write(RICH_DOC)
    t.equal(names.length, 1, 'armed pause delivers exactly one event')
    t.equal(
      names[0],
      'processinginstruction',
      'first event is the XML declaration PI'
    )
    t.equal(parser.paused, true)

    parser.resume()
    t.equal(parser.paused, false)
    parser.close()
    while (parser.paused) parser.resume()
    t.equal(
      names[names.length - 1],
      'ready',
      'parser runs to completion and resets'
    )
    t.end()
  }
)

t.test(
  'error messages and positions are independent of pause placement',
  function (t) {
    var BAD = '<root>\n  <a>text</a>\n  <b></c>\n</root>'

    function runWith(pauseEveryEvent) {
      var errors = []
      var otherEvents = []
      var parser = sax.parser(true)
      parser.onerror = function (err) {
        errors.push({
          message: err.message,
          line: parser.line,
          column: parser.column,
          position: parser.position,
          char: parser.c,
        })
        parser.resume() // historical error recovery clears parser.error
        if (pauseEveryEvent) parser.pause()
      }
      sax.EVENTS.forEach(function (ev) {
        if (ev === 'error') return
        parser['on' + ev] = function () {
          otherEvents.push(ev)
          if (pauseEveryEvent) parser.pause()
        }
      })
      parser.write(BAD)
      var guard = 0
      while (parser.paused) {
        parser.resume()
        if (++guard > 100000) throw new Error('stuck')
      }
      parser.close()
      while (parser.paused) parser.resume()
      return { errors: errors, events: otherEvents }
    }

    var plain = runWith(false)
    var throttled = runWith(true)
    t.strictSame(
      throttled.errors,
      plain.errors,
      'same errors at identical line/column/char'
    )
    t.strictSame(
      throttled.events,
      plain.events,
      'same event sequence around errors'
    )
    t.ok(
      plain.errors.length >= 3,
      'fixture produces the expected mismatched-tag errors'
    )
    t.end()
  }
)

t.test(
  'writes made while parked are queued and processed in order',
  function (t) {
    var controller = record(
      '<r><a>1</a>',
      { strict: true },
      function (parser, ev, data) {
        if (ev === 'opentag' && data.name === 'a') parser.pause()
      }
    )
    t.equal(controller.parser.paused, true)

    controller.parser.write('<b>2</b></r>')
    t.equal(
      controller.parser._queue.length,
      1,
      'later chunk waits in the queue'
    )

    controller.parser.resume()
    t.equal(controller.parser.paused, false)
    controller.closeAndDrain()

    var reference = record('<r><a>1</a><b>2</b></r>', { strict: true })
    reference.closeAndDrain()
    t.strictSame(
      controller.log,
      reference.log,
      'queued input continues from the exact checkpoint'
    )
    t.equal(controller.parser._queue.length, 0)
    t.equal(controller.parser._current, null)
    t.end()
  }
)

t.test(
  'chained write(x).close() while parked completes after resume',
  function (t) {
    var DOC = '<root><a>1</a><b>2</b></root>'

    function run(pauseEvery) {
      var parser = sax.parser(true)
      var events = []
      sax.EVENTS.forEach(function (ev) {
        parser['on' + ev] = function (data) {
          events.push(ev + (data && data.name ? ':' + data.name : ''))
          if (
            pauseEvery ||
            (ev === 'opentag' && data && data.name === 'b')
          ) {
            parser.pause()
          }
        }
      })
      // close() is queued behind the chunk that parks inside write().
      parser.write(DOC).close()
      var cycles = 0
      while (parser.paused) {
        parser.resume()
        cycles++
        if (cycles > 1000000) throw new Error('pause/resume drain stuck')
      }
      return { events: events, cycles: cycles }
    }

    var reference = sax.parser(true)
    var expected = []
    sax.EVENTS.forEach(function (ev) {
      reference['on' + ev] = function (data) {
        expected.push(ev + (data && data.name ? ':' + data.name : ''))
      }
    })
    reference.write(DOC).close()

    var every = run(true)
    t.strictSame(
      every.events,
      expected,
      'pause-after-every with chained close gives the full stream'
    )
    t.ok(every.cycles >= expected.length - 2, 'drove every parked point')

    var once = run(false)
    t.strictSame(
      once.events,
      expected,
      'single pause at <b> with chained close gives the full stream'
    )
    t.end()
  }
)

t.test(
  'internal bookkeeping does not retain processed document length',
  function (t) {
    var ITEMS = 2000
    var big =
      '<root>' + new Array(ITEMS + 1).join('<item>x</item>') + '</root>'
    var reference = record(big, { strict: false })
    reference.closeAndDrain()

    var controller = record(big, { strict: false }, function (parser) {
      parser.pause()
    })
    controller.drain()
    controller.closeAndDrain()

    t.strictSame(
      controller.log,
      reference.log,
      'large throttled parse is complete and exact'
    )
    var itemOpens = controller.log.filter(function (e) {
      return e[0] === 'opentag' && e[1].name === 'ITEM'
    }).length
    t.equal(itemOpens, ITEMS, 'every item event delivered exactly once')
    t.equal(controller.parser._queue.length, 0, 'no queued chunks remain')
    t.equal(
      controller.parser._current,
      null,
      'no parked generator remains'
    )
    t.equal(controller.parser.paused, false)
    t.equal(
      controller.parser.tags.length,
      0,
      'tag stack unwound after root close/reset'
    )
    t.equal(controller.parser.textNode, '', 'text buffer released')
    t.end()
  }
)

t.test(
  'parser can be reused after a paused parse reaches end',
  function (t) {
    var parser = sax.parser(true)
    var first = []
    var second = []
    sax.EVENTS.forEach(function (ev) {
      parser['on' + ev] = function (data) {
        first.push(ev)
        if (ev === 'opentag' && data && data.name === 'a') parser.pause()
      }
    })
    parser.write('<root><a>1</a></root>')
    t.equal(parser.paused, true)
    parser.resume()
    parser.close()
    while (parser.paused) parser.resume()
    t.ok(
      first.indexOf('ready') !== -1,
      'first document completes with ready reset'
    )

    sax.EVENTS.forEach(function (ev) {
      parser['on' + ev] = function (data) {
        second.push([ev, snapshot(data)])
        if (ev === 'comment') parser.pause()
      }
    })
    parser.write('<root><!-- hi --><b/></root>')
    t.equal(parser.paused, true, 'pause works on the reused parser')
    parser.resume()
    parser.close()
    while (parser.paused) parser.resume()
    t.ok(
      second.some(function (e) {
        return e[0] === 'comment' && e[1] === ' hi '
      })
    )
    t.ok(
      second.some(function (e) {
        return e[0] === 'closetag' && e[1] === 'root'
      })
    )
    t.end()
  }
)

t.test(
  'stream pause/resume preserves the event stream and applies backpressure',
  function (t) {
    var stream = sax.createStream(true, { xmlns: true })
    var got = []
    sax.EVENTS.forEach(function (ev) {
      if (ev === 'error' || ev === 'end' || ev === 'ready') return
      stream.on(ev, function (data) {
        got.push([ev, snapshot(data)])
        if (ev === 'opentag' && data.name === 'child') stream.pause()
      })
    })
    stream.on('error', function (err) {
      t.error(err, 'stream emitted no error')
    })

    var written = stream.write(RICH_DOC)
    t.equal(stream.paused, true, 'stream reports paused')
    t.equal(written, false, 'write() returns false to signal backpressure')
    t.equal(
      got[got.length - 1][0],
      'opentag',
      'last delivered event is the pause event'
    )

    stream.resume()
    t.equal(stream.paused, false, 'stream resumed')

    var reference = record(RICH_DOC, {
      strict: true,
      opt: { xmlns: true },
    })
    reference.closeAndDrain()
    var expected = reference.log
      .filter(function (e) {
        return e[0] !== 'ready' && e[0] !== 'end'
      })
      .map(function (e) {
        return [e[0], e[1]]
      })

    stream.on('end', function () {
      t.strictSame(
        got,
        expected,
        'stream event stream matches the parser reference'
      )
      t.end()
    })
    stream.end()
  }
)

t.test(
  'piped stream is throttled by pause/resume and delivers the whole document',
  function (t) {
    var ITEMS = 100
    var source = new Readable({ read: function () {} })
    var stream = sax.createStream(true)
    var items = 0
    var pauses = 0

    stream.on('opentag', function (node) {
      if (node.name !== 'item') return
      items++
      if (items % 20 === 0) {
        pauses++
        stream.pause()
        // The consumer finishes its work and resumes on a later tick.
        setImmediate(function () {
          stream.resume()
        })
      }
    })
    stream.on('error', function (err) {
      t.error(err, 'piped stream emitted no error')
    })

    source.pipe(stream)

    var payload = '<root>'
    for (var i = 0; i < ITEMS; i++) payload += '<item>v' + i + '</item>'
    payload += '</root>'
    // Slice into small chunks so pipe boundaries are exercised.
    for (var j = 0; j < payload.length; j += 29) {
      source.push(payload.slice(j, j + 29))
    }
    source.push(null)

    var watchdog = setTimeout(function () {
      t.fail('piped pause/resume test timed out, items=' + items)
      t.end()
    }, 10000)
    watchdog.unref && watchdog.unref()

    stream.on('end', function () {
      clearTimeout(watchdog)
      t.equal(items, ITEMS, 'all piped item events delivered exactly once')
      t.ok(
        pauses >= 4,
        'pause actually engaged several times (' + pauses + ')'
      )
      t.equal(stream.paused, false, 'stream drained at end')
      t.end()
    })
  }
)
