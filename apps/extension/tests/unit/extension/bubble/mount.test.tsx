import { act } from '@testing-library/react';
import { DEFAULT_SETTINGS } from '@mbd/storage/settings';
import { HOST_ID, mountBubble, type BubbleController } from '@/extension/bubble/mount';

vi.mock('@/extension/bubble/Bubble', () => ({ default: () => <p>bubble</p> }));
vi.mock('@/styles/index.css?inline', () => ({ default: '@property --tw-x { syntax: "*"; inherits: false }\n.btn { color: red }' }));

const mount = async () => {
  let bubble!: BubbleController;
  await act(async () => { bubble = mountBubble(DEFAULT_SETTINGS); });
  return bubble;
};
const hosts = () => document.querySelectorAll(`#${HOST_ID}`);

describe('mountBubble', () => {
  it('renders inside a shadow root, so page styles do not reach it', async () => {
    const bubble = await mount();
    expect(hosts()[0].shadowRoot?.textContent).toContain('bubble');
    expect(hosts()[0].shadowRoot?.querySelector('style')?.textContent).toContain('.btn');
    await act(async () => bubble.unmount());
    expect(hosts()).toHaveLength(0);
  });

  it('gives the page only the @property rules, once, and never a second bubble', async () => {
    await mount();
    const bubble = await mount();
    expect(hosts()).toHaveLength(1);
    const styles = document.head.querySelectorAll('#mbd-tw-properties');
    expect(styles).toHaveLength(1);
    expect(styles[0].textContent).toContain('@property --tw-x');
    expect(styles[0].textContent).not.toContain('.btn');
    await act(async () => bubble.unmount());
  });
});
