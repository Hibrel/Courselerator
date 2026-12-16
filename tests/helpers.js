import { JSDOM } from 'jsdom';

export function createDom(
  html = '<!doctype html><html><body></body></html>',
  url = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=1'
) {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  const { window } = dom;
  Object.defineProperty(window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 120,
        bottom: 24,
        width: 120,
        height: 24,
        toJSON() {
          return this;
        }
      };
    }
  });
  return { dom, window, document: window.document };
}
