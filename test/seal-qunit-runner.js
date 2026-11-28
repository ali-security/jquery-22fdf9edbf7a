/*
 * Headless runner for the jQuery QUnit test suite (test/index.html) in Chrome via puppeteer.
 * Usage: NODE_PATH=<dir with puppeteer> node test/seal-qunit-runner.js http://127.0.0.1:8000/test/index.html
 * Prints one line per test, then a per-module summary and the overall totals,
 * and exits non-zero when any test fails or the suite does not finish.
 */
/* jshint node: true, esversion: 8 */
"use strict";

const puppeteer = require( "puppeteer" );

const url = process.argv[ 2 ];
const timeoutMs = parseInt( process.argv[ 3 ] || "2400000", 10 );

// Tests that cannot pass in a current headless Chrome for reasons outside jQuery.
// They are not registered with QUnit and are listed, with the reason, in the skip report.
const EXCLUDED = {
	"ajax :: #14379 - jQuery.ajax() on unload":
		"Chrome 80+ forbids synchronous XHR during page dismissal (unload), so the request always errors",
	"offset :: fractions (see #7730 and #7885)":
		"Chrome serializes computed 'top' to 6 significant digits (1000.53px vs layout 1000.53125px), so the offset round-trip lands 1/64px short"
};

const modules = {};
const moduleOrder = [];
const failedTests = [];
const skippedTests = [];
let testCount = 0;
let finished = false;
let browser;

function printSummaryAndExit( assertions, reason ) {
	if ( finished ) {
		return;
	}
	finished = true;
	const passedTests = testCount - failedTests.length;
	const code = ( failedTests.length || reason ) ? 1 : 0;

	console.log( "" );
	console.log( "==== jQuery QUnit suite: per-module results ====" );
	moduleOrder.forEach( ( m ) => {
		const s = modules[ m ];
		console.log( "  " + m + ": " + ( s.tests - s.failed ) + "/" + s.tests + " tests passed, " +
			s.assertPassed + "/" + s.assertTotal + " assertions passed" );
	} );
	if ( failedTests.length ) {
		console.log( "Failed tests:" );
		failedTests.forEach( ( t ) => console.log( "  FAILED: " + t ) );
	}
	if ( reason ) {
		console.log( "Suite did not complete: " + reason );
	}
	console.log( "Skipped tests: " + skippedTests.length );
	skippedTests.forEach( ( t ) => console.log( "  SKIPPED: " + t.id + " -- reason: " + t.reason ) );
	if ( assertions ) {
		console.log( "Assertions: " + assertions.passed + " passed, " + assertions.failed +
			" failed, " + assertions.total + " total (" + assertions.runtime + " ms)" );
	}
	console.log( "Tests: " + passedTests + " passed, " + failedTests.length + " failed, " +
		testCount + " total" );
	console.log( code === 0 ? "RESULT: PASS" : "RESULT: FAIL" );
	const done = browser ? browser.close().catch( () => {} ) : Promise.resolve();
	done.then( () => process.exit( code ) );
}

function onReport( d ) {
	if ( d.type === "skip" ) {
		skippedTests.push( { id: d.id, reason: EXCLUDED[ d.id ] } );
		console.log( "SKIP - " + d.id );
	} else if ( d.type === "testDone" ) {
		testCount++;
		if ( !modules[ d.module ] ) {
			modules[ d.module ] = { tests: 0, failed: 0, assertPassed: 0, assertTotal: 0 };
			moduleOrder.push( d.module );
		}
		const s = modules[ d.module ];
		s.tests++;
		s.assertPassed += d.passed;
		s.assertTotal += d.total;
		if ( d.failed ) {
			s.failed++;
			failedTests.push( d.module + " :: " + d.name );
		}
		console.log( ( d.failed ? "FAIL" : "PASS" ) + " - " + d.module + " :: " + d.name +
			" (" + d.passed + "/" + d.total + ")" );
		d.failures.forEach( ( f ) => console.log( "    " + f ) );
	} else if ( d.type === "done" ) {
		printSummaryAndExit( d );
	}
}

// Runs in the page before any of its scripts; hooks QUnit's callbacks once it is defined.
function hookQUnit( excluded ) {
	if ( window !== window.top ) {
		return;
	}
	var hooked = false;
	function hook() {
		if ( hooked ) {
			return;
		}
		if ( !window.QUnit || !window.QUnit.testDone ) {
			window.setTimeout( hook, 5 );
			return;
		}
		hooked = true;
		var failures = [],
			origTest = window.QUnit.test;
		window.QUnit.test = window.test = function( name ) {
			var id = ( window.QUnit.config.currentModule || "" ) + " :: " + name;
			if ( excluded.indexOf( id ) !== -1 ) {
				window.__sealReport( { type: "skip", id: id } );
				return;
			}
			return origTest.apply( this, arguments );
		};
		window.QUnit.log( function( d ) {
			if ( !d.result ) {
				var line = d.message || "(no message)";
				if ( d.actual !== undefined || d.expected !== undefined ) {
					try {
						line += " | expected: " + window.QUnit.jsDump.parse( d.expected ) +
							" | actual: " + window.QUnit.jsDump.parse( d.actual );
					} catch ( e ) {}
				}
				failures.push( line );
			}
		} );
		window.QUnit.testDone( function( d ) {
			window.__sealReport( {
				type: "testDone", module: d.module, name: d.name,
				failed: d.failed, passed: d.passed, total: d.total,
				failures: failures
			} );
			failures = [];
		} );
		window.QUnit.done( function( d ) {
			window.__sealReport( {
				type: "done", failed: d.failed, passed: d.passed,
				total: d.total, runtime: d.runtime
			} );
		} );
	}
	hook();
}

( async () => {
	setTimeout( () => printSummaryAndExit( null, "timed out after " + timeoutMs + " ms" ), timeoutMs );

	browser = await puppeteer.launch( {
		headless: true,
		// DeprecateUnload: keep firing "unload" in iframes, which the data and ajax suites listen for
		args: [ "--no-sandbox", "--disable-dev-shm-usage",
			"--disable-features=DeprecateUnload,DeprecateUnloadByAllowList" ]
	} );
	console.log( "Browser: " + await browser.version() );
	const page = await browser.newPage();
	await page.setViewport( { width: 1280, height: 1024 } );
	page.on( "pageerror", ( err ) => console.log( "PAGE ERROR: " + ( err && err.message ) ) );
	page.on( "dialog", ( dialog ) => {
		console.log( "PAGE DIALOG: " + dialog.message() );
		dialog.accept().catch( () => {} );
	} );
	await page.exposeFunction( "__sealReport", onReport );
	await page.evaluateOnNewDocument( hookQUnit, Object.keys( EXCLUDED ) );
	console.log( "UserAgent: " + await browser.userAgent() );
	await page.goto( url, { waitUntil: "load", timeout: 120000 } );
} )().catch( ( err ) => {
	console.log( "Runner error: " + ( err && err.stack || err ) );
	printSummaryAndExit( null, "runner error" );
} );
