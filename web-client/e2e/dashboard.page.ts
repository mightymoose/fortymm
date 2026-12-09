import type { Locator, Page } from "@playwright/test";

export class DashboardPage {
  private readonly page: Page;
  public readonly heading: Locator;
  // The welcome, named by its heading: its links are its own, apart from the layout's bars'.
  public readonly welcome: Locator;
  // The quiet note about the name picked for this device (needs its identity, so a secure context).
  public readonly generatedNameNote: Locator;
  public readonly changeNameLink: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { level: 1, name: 'Glad you’re here.' });
    this.welcome = page.getByRole('region', { name: 'Glad you’re here.' });
    this.generatedNameNote = page.locator('.generated-name-note');
    this.changeNameLink = page.getByRole('link', { name: 'Change your name' });
  }

  welcomeLink(name: 'New match' | 'Browse matches') {
    return this.welcome.getByRole('link', { name });
  }

  // The text colour of one of the welcome's links, at rest or under the pointer.
  async welcomeLinkColour(name: 'New match' | 'Browse matches', { hovered }: { hovered: boolean }) {
    const link = this.welcomeLink(name);
    if (hovered) await link.hover();
    else await this.page.mouse.move(0, 0);
    return link.evaluate((element) => getComputedStyle(element).color);
  }

  async goto() {
    await this.page.goto("/");
  }

  // Whether the page is wider than its viewport, i.e. scrolls sideways.
  scrollsSideways() {
    return this.page.evaluate('document.documentElement.scrollWidth > document.documentElement.clientWidth');
  }

  // Resolves once the service worker (production builds only) has precached the app and controls
  // this page, so later loads work with no network.
  async waitUntilAvailableOffline() {
    await this.page.waitForFunction('navigator.serviceWorker.controller !== null');
  }
};
