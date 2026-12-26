// The rag-chatbot template on an FAQ accordion, where each question is a button that opens its answer. A question stays
// in the index above its own answer, and leaves with an answer the page hides or does not hold.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { htmlToText } from './collectPages.mjs';
import { buildIndex, searchIndex } from './siteIndex.mjs';

const QUESTION = 'Do you ship to Canada?';
const ANSWER = 'Orders arrive in 5 to 8 days.';
const OTHER = 'We only deliver in Algeria on Fridays.';
const button = (inner) => `<button type="button" aria-expanded="false" aria-controls="a1">${inner}</button>`;
const search = (text) => searchIndex(buildIndex([{ url: '/faq', title: 'Help', text }]), 'ship to Canada');

test('a question written as a button that opens its answer stays above it, and a search finds it', () => {
  const items = {
    'a button in a heading': [`<h2>${button(QUESTION)}</h2>`, `## ${QUESTION}`],
    'a heading in a button': [button(`<h3>${QUESTION}</h3>`), `### ${QUESTION}`],
    'a button alone': [`<div>${button(`<span>${QUESTION}</span>`)}</div>`, QUESTION],
  };
  for (const [name, [question, line]] of Object.entries(items)) {
    // Bootstrap closes an answer with a class, which leaves it in the text.
    const html = `<main><h1>Help</h1>${question}<div id="a1" class="collapse"><p>${ANSWER}</p></div></main>`;
    const text = htmlToText(html);
    assert.equal(text, `# Help\n\n${line}\n\n${ANSWER}`, name);
    assert.ok(search(text)[0]?.text.includes(ANSWER), name);
  }
});

test('a question whose answer is not the next text stays out, so it never stands above another text', () => {
  const question = `<h2>${button(QUESTION)}</h2>`;
  const pages = {
    'hidden, as the accordion of the W3C': `${question}<div id="a1" hidden>${ANSWER}</div><p>${OTHER}</p>`,
    'hidden by its style': `${question}<div id="a1" style="display:none">${ANSWER}</div><p>${OTHER}</p>`,
    'empty, as Radix leaves it': `${question}<div id="a1"></div><p>${OTHER}</p>`,
    'not in the page': `${question}<p>${OTHER}</p>`,
    'after another text': `${question}<p>${OTHER}</p><div id="a1">${ANSWER}</div>`,
    'in an element that holds the question too': `<div id="a1">${question}<p>${OTHER}</p></div>`,
    'not named by the button': `<h2><button aria-expanded="false">${QUESTION}</button></h2><p>${OTHER}</p>`,
  };
  for (const [name, html] of Object.entries(pages)) {
    const text = htmlToText(`<main><h1>Help</h1>${html}</main>`);
    assert.ok(!text.includes(QUESTION), name);
    assert.ok(text.includes(OTHER), name);
    assert.deepEqual(search(text), [], name);
  }
  const outside = `<main><p>${OTHER}</p>${question}</main><div id="a1">${ANSWER}</div>`;
  assert.equal(htmlToText(outside), OTHER);
});

test('a search for a section finds its answers, whether its questions are smaller headings or the same', () => {
  const item = (level, id, question, answer) => (
    `<h${level}><button aria-expanded="false" aria-controls="${id}">${question}</button></h${level}>`
    + `<div id="${id}" class="collapse">${answer}</div>`);
  // Bootstrap writes a question as an <h2>, often under a section that is an <h2> too.
  for (const level of [2, 3]) {
    const text = htmlToText(`<main><h1>Help</h1>
      <h2>Shipping</h2>${item(level, 'a', 'How long does it take?', 'It takes 5 to 8 days.')}
      <h2>Warranty</h2>${item(level, 'b', 'What is covered?', 'Broken parts, for two years.')}
      ${item(level, 'c', 'Who pays the return?', 'We do.')}</main>`);
    const index = buildIndex([{ url: '/faq', title: 'Help', text }]);
    assert.deepEqual(searchIndex(index, 'warranty').map((hit) => hit.text).sort(),
      ['Broken parts, for two years.', 'We do.']);
    assert.deepEqual(searchIndex(index, 'how long is the warranty').find((hit) => hit.text.startsWith('Broken')), {
      title: 'Help', sections: ['Warranty'], heading: 'What is covered?', url: '/faq',
      text: 'Broken parts, for two years.',
    });
  }
});

test('the headings inside an answer sit under its question, and the next question sits beside it', () => {
  const item = (level, id, question, answer) => (
    `<h${level}><button aria-expanded="false" aria-controls="${id}">${question}</button></h${level}>`
    + `<div id="${id}" class="collapse">${answer}</div>`);
  for (const level of [2, 3]) {
    const part = (name, text) => `<h${level + 1}>${name}</h${level + 1}><p>${text}</p>`;
    const text = htmlToText(`<main><h1>Help</h1><h2>Shipping</h2>
      ${item(level, 'a', 'Do you deliver abroad?', part('Within Europe', 'In five days.') + part('Elsewhere', 'In ten.'))}
      ${item(level, 'b', 'Can I return an item?', '<p>Yes, for 30 days.</p>')}
      <h2>Payment</h2><p>By card.</p></main>`);
    const { passages } = buildIndex([{ url: '/faq', title: 'Help', text }]);
    assert.deepEqual(passages.map((passage) => [...passage.sections ?? [], passage.heading, passage.text]), [
      ['Shipping', 'Do you deliver abroad?', 'Within Europe', 'In five days.'],
      ['Shipping', 'Do you deliver abroad?', 'Elsewhere', 'In ten.'],
      ['Shipping', 'Can I return an item?', 'Yes, for 30 days.'],
      ['Payment', 'By card.'],
    ]);
  }
});

test('a heading with words of its own beside its button stays the heading of a section', () => {
  const buttons = ['Show', '<svg></svg>'].map((inner) => button(inner));
  for (const toggle of buttons) {
    const text = htmlToText(`<main><h2>Returns</h2><p>Within 30 days.</p>
      <h2>Shipping ${toggle}</h2><div id="a1" class="collapse"><p>${ANSWER}</p></div></main>`);
    assert.equal(text, `## Returns\n\nWithin 30 days.\n\n## Shipping\n\n${ANSWER}`, toggle);
  }
  const numbered = `<main><h2>1. ${button(QUESTION)}</h2><div id="a1" class="collapse"><p>${ANSWER}</p></div></main>`;
  assert.equal(htmlToText(numbered), `## 1. ${QUESTION}\n\n${ANSWER}`);
});

test('a button that acts on the page, opens a menu or is hidden stays out', () => {
  const buttons = [
    '<button>Add to cart</button>',
    '<h2><button>Add to cart</button></h2>',
    '<button aria-expanded="false" aria-controls="a1" hidden>Old question</button><div id="a1"></div>',
    '<nav><button aria-expanded="false" aria-controls="a1">Products</button></nav><div id="a1"></div>',
  ];
  for (const html of buttons) {
    assert.equal(htmlToText(`<main><p>Open daily.</p>${html}</main>`), 'Open daily.', html);
  }
  const menu = '<button aria-expanded="false" aria-haspopup="menu" aria-controls="m1">Sort by</button>'
    + '<ul id="m1" class="closed"><li>Price</li></ul>';
  assert.equal(htmlToText(`<main>${menu}</main>`), 'Price');
});
