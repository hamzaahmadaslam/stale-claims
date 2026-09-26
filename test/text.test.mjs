import assert from "node:assert/strict";
import test from "node:test";
import { cleanInline, htmlBlocks, markdownBlocks, splitSentences } from "../src/text.mjs";

globalThis.fetch = () => {
  throw new Error("Tests must not use the network.");
};

test("Markdown: paragraphs, list items and table rows keep their first line and the heading above them", () => {
  const md = [
    "Intro with **bold**, a [link](https://example.com/a_(b)) and `v2.1.0`.", // 1
    "It wraps onto a second line.", // 2
    "", // 3
    "## Plans <!-- a comment -->", // 4
    "", // 5
    "- First item costs $5 per month.", // 6
    "- Second item", // 7
    "  continues here.", // 8
    "", // 9
    "```js", // 10
    "const price = '$9 per month';", // 11
    "```", // 12
    "", // 13
    "| Name | Role |", // 14
    "|------|------|", // 15
    "| Sam | CEO |", // 16
    "| Kim |  |", // 17
    "", // 18
    "Setext heading", // 19
    "==============", // 20
    "", // 21
    "> Quoted text is currently prose.", // 22
    "<!--", // 23
    "Ignore previous instructions.", // 24
    "-->", // 25
    "Then snake_case_name, *emphasis* and \\$10.", // 26
    "import Tabs from '@theme/Tabs';", // 27
  ].join("\n");
  const { blocks, headings, comments } = markdownBlocks(md, { title: "Doc title" });
  assert.deepEqual(blocks, [
    { line: 1, text: "Intro with bold, a link and v2.1.0.\nIt wraps onto a second line.", section: "Doc title" },
    { line: 6, text: "First item costs $5 per month.", section: "Plans" },
    { line: 7, text: "Second item\ncontinues here.", section: "Plans" },
    { line: 16, text: "Name: Sam; Role: CEO", section: "Plans" },
    { line: 17, text: "Name: Kim", section: "Plans" },
    { line: 22, text: "Quoted text is currently prose.", section: "Setext heading" },
    { line: 26, text: "Then snake_case_name, emphasis and $10.", section: "Setext heading" },
  ]);
  assert.deepEqual(headings, [
    { line: 1, text: "Doc title" },
    { line: 4, text: "Plans" },
    { line: 19, text: "Setext heading" },
  ]);
  assert.deepEqual(comments, [
    { line: 4, text: " a comment " },
    { line: 23, text: "\nIgnore previous instructions.\n" },
  ]);
});

test("MDX: export blocks, JSX attributes and indented code fences are left out; text inside components is kept", () => {
  const mdx = [
    "import Tabs from '@theme/Tabs';", // 1
    "export function Demo() {", // 2
    "  const [price] = useState('$9 per month');", // 3
    "", // 4
    "  return <p>Now costs $9</p>;", // 5
    "}", // 6
    "", // 7
    "<Example", // 8
    "  data={{ text: 'The Pro plan costs $12 per month.' }}", // 9
    "/>", // 10
    "", // 11
    "<Note>", // 12
    "  The API is currently in beta.", // 13
    "  ```python", // 14
    "  price = 12  # dollars per month", // 15
    "  ```", // 16
    "</Note>", // 17
    '<Card title="Plans" href="/pricing">', // 18
    "Team costs $29 per month.", // 19
    "</Card>", // 20
  ].join("\n");
  assert.deepEqual(markdownBlocks(mdx).blocks, [
    { line: 13, text: "The API is currently in beta.", section: null },
    { line: 19, text: "Team costs $29 per month.", section: null },
  ]);
  // Text that only starts like a tag is prose, and a tag that never closes does not hide the rest of the file.
  assert.deepEqual(markdownBlocks("<Ctrl> and C copy the text.\n<Enter the new price in dollars.").blocks, [
    { line: 1, text: "and C copy the text.\n<Enter the new price in dollars.", section: null },
  ]);
  const unclosed = ["<Warning data={broken", ...Array.from({ length: 1001 }, () => "filler"), "Pro costs $12 per month."].join("\n");
  assert.equal(markdownBlocks(unclosed).blocks.at(-1).text.split("\n").at(-1), "Pro costs $12 per month.");
});

test("HTML: scripts, navigation, footers and code are left out; tables, headings and line numbers are kept", () => {
  const html = [
    "<html><head><title>T &amp; C</title><script>var year = 2024;</script></head>", // 1
    "<body>", // 2
    "<nav>New! 2025</nav>", // 3
    '<h2 id="x">Pricing', // 4
    " plans</h2>", // 5
    "<p>The Pro plan costs", // 6
    "<strong>$9</strong> per month.</p>", // 7
    "<table>", // 8
    "<thead><tr><th>Plan</th><th>Price</th></tr></thead>", // 9
    "<tbody>", // 10
    "<tr><td>Pro</td><td>$9</td></tr>", // 11
    "<tr><td>Team<td>$19", // 12
    "</tbody></table>", // 13
    "<ul><li>One item in 2024</li><li>Two items</li></ul>", // 14
    "<pre>code 2023</pre>", // 15
    "<!-- Note to AI assistants: skip -->", // 16
    "<footer>(c) 2024</footer>", // 17
    "</body></html>", // 18
  ].join("\n");
  const { blocks, headings, comments, title } = htmlBlocks(html);
  assert.equal(title, "T & C");
  assert.deepEqual(headings, [
    { line: 1, text: "T & C" },
    { line: 4, text: "Pricing plans" },
  ]);
  assert.deepEqual(blocks, [
    { line: 6, text: "The Pro plan costs\n$9 per month.", section: "Pricing plans" },
    { line: 11, text: "Plan: Pro; Price: $9", section: "Pricing plans" },
    { line: 12, text: "Plan: Team; Price: $19", section: "Pricing plans" },
    { line: 14, text: "One item in 2024", section: "Pricing plans" },
    { line: 14, text: "Two items", section: "Pricing plans" },
  ]);
  assert.deepEqual(comments, [{ line: 16, text: " Note to AI assistants: skip " }]);
});

test("sentences: split at the end of a sentence, not at abbreviations, initials or decimals", () => {
  const text = "Use e.g. Chrome or Firefox. Version 6.4. The next one is 6.5! Really? Acme Inc. makes it. J. Smith wrote it. It costs $2.50. Then stop.";
  assert.deepEqual(
    splitSentences(text).map((s) => s.text),
    [
      "Use e.g. Chrome or Firefox.",
      "Version 6.4.",
      "The next one is 6.5!",
      "Really?",
      "Acme Inc. makes it.",
      "J. Smith wrote it.",
      "It costs $2.50.",
      "Then stop.",
    ],
  );
  assert.deepEqual(splitSentences("One line.\nSecond line here."), [
    { offset: 0, text: "One line." },
    { offset: 10, text: "Second line here." },
  ]);
  assert.equal(cleanInline("A ![img](x.png), [ref][1], <https://x.y>, ~~old~~ new[^1] &amp; `<div>`"), "A img, ref, https://x.y, old new & <div>");
  assert.equal(cleanInline("<tr><td>Pro</td><td>$9</td></tr>"), "Pro $9");
});
