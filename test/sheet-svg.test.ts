import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkSvg, SVG_ELEMENTS, svgElements } from "../server/sheet/svg.ts";
import { RENDER_BOMBS, STRUCTURE_BOMBS } from "./sheet-payloads.ts";

const ACCEPTED = [
  '<rect class="box" x="80" y="120" width="260" height="110"/>',
  '<g class="c1"><path class="arrow flow" d="M340 175 H470"/><circle class="pulse" cx="10" cy="10" r="4"></circle></g>',
  '<text class="t" x="600" y="375">Tom &amp; Jerry &lt;3 &gt; &quot;&apos; &#169; &#x1F600;</text>',
  '<defs><linearGradient id="g1"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect fill="url(#g1)" width="10" height="10"/>',
  "<rect fill=\"url( '#g1' )\" stroke='url(\"#g2\")'/>",
  '<radialGradient id="r" href="#g1"/><linearGradient id="q" xlink:href="#b-2.x"/>',
  '<text xml:space="preserve" xml:lang="ru">  а  <tspan dy="1.2em">б</tspan></text>',
  '<rect\n  x = \'1\'\n\ty="2"\r\n/>',
  '\n  <circle r="3"/>\n\t<line x2="5"/>  \n',
  "<g><title>A</title><desc>B</desc></g><polyline points=\"0,0 1,1\"/><polygon points=\"0,0 1,1 2,0\"/><ellipse rx=\"2\" ry=\"1\"/>",
  '<rect opacity=".5" stroke-width="4"/>',
  '<text x="10" y="10">a > b, c = "d", ok;</text>',
  '<path stroke-dasharray="1" d="M0 0"/><path stroke-dasharray="10 12" d="M0 0"/><path stroke-dasharray="10px, 12px" d="M0 0"/>',
  '<path stroke-dasharray="none"/><path stroke-dasharray="1.5mm 2pt 1pc 1cm 1in 1%"/><path stroke-dasharray="1e1 1E2"/>',
  '<g id="stager"/><g id="crew"/><g id="my-crew-1"/><g id="crewx"/><g class="stage crew-x"/>',
  '<rect class="dash" mask="url(#a)" clip-path="circle(40%)" marker-end="url(#m)"/>',
  `${"<g>".repeat(31)}<rect/>${"</g>".repeat(31)}`,
  "<rect/>".repeat(400),
];

const REFUSED: [string, string][] = [
  ['<svg><rect/></svg>', "an <svg> wrapper"],
  ['<?xml version="1.0"?><rect/>', "an XML declaration"],
  ["<?php echo 1 ?>", "a processing instruction"],
  ["<!-- note --><rect/>", "a comment"],
  ["<text><![CDATA[x]]></text>", "CDATA"],
  ["<!DOCTYPE svg><rect/>", "a doctype"],
  ['<!ENTITY x "y"><rect/>', "a declaration"],
  ["<text>&nbsp;</text>", "the entity &nbsp;"],
  ['<rect fill="&foo;"/>', "the entity &foo;"],
  ["<text>a & b</text>", "a bare & (write &amp;)"],
  ["<text>&#0;</text>", "the entity &#0;"],
  ["<text>&#xD800;</text>", "the entity &#xD800;"],
  ["<script>alert(1)</script>", "the element <script>"],
  ["<Script/>", "the element <Script>"],
  ["<RECT/>", "the element <RECT>"],
  ["<lineargradient/>", "the element <lineargradient>"],
  ["<foreignObject/>", "the element <foreignObject>"],
  ['<image href="#a"/>', "the element <image>"],
  ['<a href="#a"><rect/></a>', "the element <a>"],
  ["<style>rect{}</style>", "the element <style>"],
  ["<iframe/>", "the element <iframe>"],
  ["<feImage/>", "the element <feImage>"],
  ["<filter/>", "the element <filter>"],
  ['<use href="#a"/>', "the element <use>"],
  ['<mask id="m"/>', "the element <mask>"],
  ['<pattern id="p"/>', "the element <pattern>"],
  ['<animate attributeName="x" to="5"/>', "the element <animate>"],
  ['<animateTransform attributeName="transform"/>', "the element <animateTransform>"],
  ['<animateMotion dur="2s"/>', "the element <animateMotion>"],
  ['<set attributeName="fill" to="red"/>', "the element <set>"],
  ['<mpath href="#p"/>', "the element <mpath>"],
  ['<marker id="m"><path d="M0 0"/></marker>', "the element <marker>"],
  ['<clipPath id="c"><rect/></clipPath>', "the element <clipPath>"],
  ['<svg:rect xmlns:svg="http://www.w3.org/2000/svg"/>', "the element <svg:rect>"],
  ['<rect onclick="x()"/>', "the attribute onclick"],
  ['<rect ONLOAD="x()"/>', "the attribute ONLOAD"],
  ['<rect onClick="x()"/>', "the attribute onClick"],
  ['<rect\nonbegin="x()"/>', "the attribute onbegin"],
  ['<rect\ton\tclick="x()"/>', "the attribute on"],
  ['<rect o\nnclick="x()"/>', 'the markup «<rect o nclick="x()"/>»'],
  ['<rect x="1"onclick="2"/>', 'the markup «<rect x="1"onclick="2"/>»'],
  ["<rect x=1/>", "the markup «<rect x=1/>»"],
  ['<rect x="1" x="2"/>', "the attribute x twice"],
  ['<rect x="1/>', 'the markup «<rect x="1/>»'],
  ['<rect x="a<b"/>', 'the markup «<rect x="a<b"/>»'],
  ["<rect/ >", "the markup «<rect/ >»"],
  ["< rect/>", "the markup «< rect/>»"],
  ["<rect", "the markup «<rect»"],
  ['<rect style="fill:red"/>', "the attribute style"],
  ['<rect STYLE="fill:red"/>', "the attribute STYLE"],
  ['<rect filter="url(#f)"/>', "the attribute filter"],
  ['<rect filter="blur(9px)"/>', "the attribute filter"],
  ['<linearGradient href="https://example.com/x.svg#a"/>', 'href="https://example.com/x.svg#a"'],
  ['<linearGradient xlink:href="javascript:alert(1)"/>', 'xlink:href="javascript:alert(1)"'],
  ['<linearGradient href=" #a"/>', 'href=" #a"'],
  ['<linearGradient href="#a b"/>', 'href="#a b"'],
  ['<linearGradient href="#"/>', 'href="#"'],
  ['<linearGradient HREF="data:text/html,x"/>', 'HREF="data:text/html,x"'],
  ['<linearGradient XLINK:HREF="#a"/>', "the attribute XLINK:HREF"],
  ['<rect xmlns="http://www.w3.org/1999/xhtml"/>', "the attribute xmlns"],
  ['<rect xmlns:x="urn:x"/>', "the attribute xmlns:x"],
  ['<rect xml:base="https://example.com/"/>', "the attribute xml:base"],
  ['<rect ev:event="click"/>', "the attribute ev:event"],
  ['<rect fill="url(https://example.com/x)"/>', 'fill="url(https://example.com/x)"'],
  ['<rect fill="URL(https://example.com/x)"/>', 'fill="URL(https://example.com/x)"'],
  ['<rect fill="url(#a) url(b)"/>', 'fill="url(#a) url(b)"'],
  ['<rect fill="u r l(b)"/>', 'fill="u r l(b)"'],
  ['<rect mask="u&#114;l(https://example.com/x)"/>', 'mask="url(https://example.com/x)"'],
  ['<rect mask="\\75 rl(https://example.com/x)"/>', 'mask="\\75 rl(https://example.com/x)"'],
  ['<rect fill="java&#x0A;script:alert(1)"/>', 'fill="java script:alert(1)"'],
  ['<rect fill="JavaScript:x"/>', 'fill="JavaScript:x"'],
  ['<rect fill="data:x"/>', 'fill="data:x"'],
  ['<rect mask="@import \'x.css\'"/>', "mask=\"@import 'x.css'\""],
  ['<rect width="expression(alert(1))"/>', 'width="expression(alert(1))"'],
  ["<rect mask=\"image-set('#a' 1x)\"/>", "mask=\"image-set('#a' 1x)\""],
  ["<rect mask=\"-webkit-image-set('#a' 1x)\"/>", "mask=\"-webkit-image-set('#a' 1x)\""],
  ["<rect cursor=\"IMAGE-SET('#a' 1x), auto\"/>", "cursor=\"IMAGE-SET('#a' 1x), auto\""],
  ["<rect mask=\"image-set ('#a' 1x)\"/>", "mask=\"image-set ('#a' 1x)\""],
  ["<rect mask=\"image('#a')\"/>", "mask=\"image('#a')\""],
  ["<rect mask=\"cross-fade(red, blue)\"/>", 'mask="cross-fade(red, blue)"'],
  ['<rect fill="element(#a)"/>', 'fill="element(#a)"'],
  ['<rect fill="-moz-element(#a)"/>', 'fill="-moz-element(#a)"'],
  ["<rect mask=\"src('#a')\"/>", "mask=\"src('#a')\""],
  ['<rect fill="url(/**/#a)"/>', 'fill="url(/**/#a)"'],
  ['<g id="stage"/>', 'id="stage"'],
  ['<g id=" stage "/>', 'id=" stage "'],
  ['<g id="Stage"/>', 'id="Stage"'],
  ['<g id="crew-layers"/>', 'id="crew-layers"'],
  ['<linearGradient id="crew-reveal-1"/>', 'id="crew-reveal-1"'],
  ['<g id="CREW-x"/>', 'id="CREW-x"'],
  ['<line stroke-dasharray="0.5"/>', 'stroke-dasharray="0.5"'],
  ['<line stroke-dasharray=".5"/>', 'stroke-dasharray=".5"'],
  ['<line stroke-dasharray="1 0.99"/>', 'stroke-dasharray="1 0.99"'],
  ['<line stroke-dasharray="0"/>', 'stroke-dasharray="0"'],
  ['<line stroke-dasharray="-4 4"/>', 'stroke-dasharray="-4 4"'],
  ['<line stroke-dasharray="1e-1"/>', 'stroke-dasharray="1e-1"'],
  ['<line stroke-dasharray="0.05 0.05"/>', 'stroke-dasharray="0.05 0.05"'],
  ['<line STROKE-DASHARRAY="0.5"/>', 'STROKE-DASHARRAY="0.5"'],
  ['<line stroke-dasharray="calc(2px - 1.9px)"/>', 'stroke-dasharray="calc(2px - 1.9px)"'],
  ['<line stroke-dasharray="1em"/>', 'stroke-dasharray="1em"'],
  ['<line stroke-dasharray="4Q"/>', 'stroke-dasharray="4Q"'],
  ['<line stroke-dasharray="2vw"/>', 'stroke-dasharray="2vw"'],
  ['<line stroke-dasharray=""/>', 'stroke-dasharray=""'],
  ['<line stroke-dasharray="var(--a)"/>', 'stroke-dasharray="var(--a)"'],
  ["<g><rect></g>", "</g> before </rect>"],
  ["<g><rect/>", "<g> without its </g>"],
  ["<rect/></g>", "</g> without its <g>"],
  ["<g></G>", "</G> before </g>"],
  ["<g></g ></g>", "</g> without its <g>"],
  ["<text>a ]]> b</text>", "the markup «]]>»"],
  ["<text>\u0001</text>", "an invalid character"],
  ["<text>\uD800</text>", "an invalid character"],
];

const LIMITED: [string, string, "elements" | "depth" | "words"][] = [
  ["401 elements", "<rect/>".repeat(401), "elements"],
  ["401 elements in groups", `<g>${"<rect/>".repeat(399)}</g><g/>`, "elements"],
  ["33 levels", `${"<g>".repeat(32)}<rect/>${"</g>".repeat(32)}`, "depth"],
  ["33 levels of text", `${"<g>".repeat(30)}<text>a<tspan>b<tspan>c</tspan></tspan></text>${"</g>".repeat(30)}`, "depth"],
  ["words before the shapes", 'My title <rect width="10"/>', "words"],
  ["words after the shapes", '<rect width="10"/> and more', "words"],
  ["words in a group", "<g>hello</g>", "words"],
  ["words between two closing tags", "<g></g >x</g>", "words"],
  ["an entity outside text", "<rect/>&amp;", "words"],
  ["a no-break space outside text", "<rect/>&#160;", "words"],
  ["nothing at all", "", "words"],
  ["only spaces", " \n\t ", "words"],
  ["only text", "Hello there", "words"],
];

describe("the SVG a layer may hold", () => {
  test("the element list is the one of the contract, without the elements that repeat or animate other shapes", () => {
    assert.deepEqual([...SVG_ELEMENTS].sort(), ["circle", "defs", "desc", "ellipse", "g", "line", "linearGradient", "path", "polygon", "polyline", "radialGradient", "rect", "stop", "text", "title", "tspan"]);
  });

  for (const fragment of ACCEPTED) {
    test(`accepts ${JSON.stringify(fragment).slice(0, 90)}`, () => {
      assert.deepEqual(checkSvg(fragment), { ok: true });
    });
  }

  for (const [fragment, what] of REFUSED) {
    test(`refuses ${JSON.stringify(fragment).slice(0, 70)} naming ${what}`, () => {
      assert.deepEqual(checkSvg(fragment), { ok: false, what });
    });
  }

  test("a dash made of thousands of digits is refused at once", () => {
    const fragment = `<line stroke-dasharray="${"1".repeat(16_000)}!"/>`;
    const started = performance.now();
    assert.equal(checkSvg(fragment).ok, false);
    assert.ok(performance.now() - started < 100);
  });

  for (const [name, fragment, limit] of LIMITED) {
    test(`refuses ${name} as over the ${limit} limit`, () => {
      assert.deepEqual(checkSvg(fragment), { ok: false, limit });
    });
  }

  for (const [name, fragment, what] of RENDER_BOMBS) {
    test(`refuses the render bomb «${name}», naming ${what}`, () => {
      assert.deepEqual(checkSvg(fragment), { ok: false, what });
    });
  }

  for (const [name, fragment, limit] of STRUCTURE_BOMBS) {
    test(`refuses the render bomb «${name}» quickly, as over the ${limit} limit`, () => {
      const started = performance.now();
      assert.deepEqual(checkSvg(fragment), { ok: false, limit });
      assert.ok(performance.now() - started < 100);
    });
  }

  test("a refusal names what it refuses in at most 80 characters", () => {
    const cases = [
      `<rect fill="url(https://example.com/${"x".repeat(200)})"/>`,
      `<${"x".repeat(5000)}/>`,
      `<rect ${"a".repeat(65000)}:b="1"/>`,
      `<rect on${"c".repeat(5000)}="1"/>`,
      `<g></${"g".repeat(300)}>`,
      `<rect ${"w".repeat(300)}="1" ${"w".repeat(300)}="2"/>`,
      `<rect fill="&${"x".repeat(300)};"/>`,
    ];
    for (const fragment of cases) {
      const result = checkSvg(fragment);
      assert.equal(result.ok, false);
      const what = !result.ok && "what" in result ? result.what : "";
      assert.ok(what.length > 0 && [...what].length <= 80, `${what.length}: ${what.slice(0, 120)}`);
    }
    const value = checkSvg(`<rect fill="url(https://example.com/${"x".repeat(200)})"/>`);
    assert.ok(!value.ok && "what" in value && value.what.endsWith('…"'), JSON.stringify(value));
    const element = checkSvg(`<${"x".repeat(5000)}/>`);
    assert.ok(!element.ok && "what" in element && element.what.startsWith("the element <xxx") && element.what.endsWith("…"), JSON.stringify(element));
  });

  test("a well-formed fragment at the limits is checked quickly", () => {
    const fragment = `${"<g>".repeat(30)}${'<rect x="1" y="2" width="3" height="4"/>'.repeat(370)}${"</g>".repeat(30)}`;
    const started = performance.now();
    assert.deepEqual(checkSvg(fragment), { ok: true });
    assert.ok(performance.now() - started < 50);
  });

  test("svgElements counts the elements of a checked fragment", () => {
    assert.equal(svgElements('<g class="c1"><path d="M0 0"/><text>a &lt;b&gt; <tspan>c</tspan></text></g>'), 4);
    assert.equal(svgElements(ACCEPTED.at(-1)!), 400);
    assert.equal(svgElements(""), 0);
  });
});
