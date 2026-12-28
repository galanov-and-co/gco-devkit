import type { StoryObj } from '@storybook/html-vite';

export default { title: 'samples' };

export const Good: StoryObj = { render: () => '<p class="box">A small part of a page</p>' };
export const Other: StoryObj = { render: () => '<p class="box">Another part</p>' };
export const Fading: StoryObj = {
  render: () =>
    '<style>@keyframes appear { from { opacity: 0 } }</style><p class="box" style="animation: appear 3s">Appears slowly</p>',
};
export const LeftToRight: StoryObj = {
  render: () => {
    document.documentElement.dir = 'ltr';
    return '<p class="box">Never mirrored</p>';
  },
};
export const Routed: StoryObj = {
  render: () => {
    history.replaceState(null, '', '/settings');
    return '<p class="box">Has its own address</p>';
  },
};
export const Leaving: StoryObj = {
  render: () => {
    setTimeout(() => location.assign('/preview.html'), 100);
    return '<p class="box">Goes to another page</p>';
  },
};
export const Switching: StoryObj = {
  render: () => {
    setTimeout(
      () => location.assign(location.href.replace('samples--switching', 'samples--good')),
      100,
    );
    return '<p class="box">Goes to another story</p>';
  },
};
export const Empty: StoryObj = { render: () => '<div></div>' };
export const Crashed: StoryObj = {
  render: () => {
    throw new Error('no such option');
  },
};
export const SmallButton: StoryObj = {
  render: () =>
    '<button type="button" class="tiny" style="inline-size: 28px; block-size: 28px; padding: 0">x</button>',
};
export const TextLink: StoryObj = { render: () => '<a href="#more">Read more</a>' };
export const ButtonLink: StoryObj = {
  render: () => '<a href="#more" class="tiny" style="display: inline-block">Read more</a>',
};
export const InlineButtonLink: StoryObj = {
  render: () => '<a href="#buy" class="tiny" style="background: #ddd; padding: 2px 6px">Buy</a>',
};
export const IconLink: StoryObj = {
  render: () =>
    '<a href="#buy" class="tiny" aria-label="Buy"><svg width="20" height="20"><circle cx="10" cy="10" r="8" /></svg></a>',
};
export const LinkInSentence: StoryObj = {
  render: () =>
    '<p>See <a href="#terms" style="text-decoration: none; border-block-end: 1px solid">the terms</a> first.</p>',
};

// One element for good, so that a change of language finds the text it converted before.
const texts = document.createElement('div');
texts.innerHTML =
  '<p> Hello </p><img alt="A cat" id="cat"><code>npm run</code><p translate="no">Ada</p>';
export const Texts: StoryObj = { render: () => texts };
