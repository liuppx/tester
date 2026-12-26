/**
 * marketplace — static-URL smoke and independent disk reads (MP-API-002 .. 004).
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect } from '../fixtures';
import { catalogBaseURL, readIndex, readPackages, readToolsIndex, readToolsPackages } from './helpers';

test(localizedTitle("【可选静态 URL 与冒烟 / API】 MP-API-002 静态 URL GET /packages.json 可获取且为合法 JSON", "MP-API-002 static URL GET /packages.json is 2xx and grouped cn/en"), async ({ request }) => {
  const baseURL = catalogBaseURL();
  test.skip(!baseURL, 'No Marketplace catalog endpoint is configured');
  const res = await request.get(`${baseURL}/packages.json`);
  expect(res.status()).toBeGreaterThanOrEqual(200);
  expect(res.status()).toBeLessThan(300);
  const body = await res.json();
  expect(body).toHaveProperty('cn');
  expect(body).toHaveProperty('en');
  if (process.env.MARKETPLACE_LOCAL_BASE_URL) expect(body).toEqual(readPackages());
});

test(localizedTitle("【可选静态 URL 与冒烟 / API】 MP-API-003 工具索引与工具包的 ID 和版本一一对应", "MP-API-003 tool catalog and packages expose the same unique IDs and versions"), async ({ request }) => {
  const baseURL = catalogBaseURL();
  test.skip(!baseURL, 'No Marketplace catalog endpoint is configured');
  const res = await request.get(`${baseURL}/tools/packages.json`);
  expect(res.status()).toBeGreaterThanOrEqual(200);
  expect(res.status()).toBeLessThan(300);
  const body = await res.json();
  expect(Array.isArray(body)).toBe(true);
  expect(body.length).toBeGreaterThan(0);
  const response = await request.get(`${baseURL}/tools/index.json`);
  expect(response.ok()).toBe(true);
  const index = await response.json();
  expect(Array.isArray(index)).toBe(true);
  const versions = (entries: { id: string; version: string }[]) => {
    const pairs = new Map<string, string>();
    for (const { id, version } of entries) {
      expect(id).toMatch(/\S/);
      expect(version).toMatch(/\S/);
      expect(pairs.has(id), `duplicate tool ID ${id}`).toBe(false);
      pairs.set(id, version);
    }
    return pairs;
  };
  expect(versions(index)).toEqual(versions(body));
  if (process.env.MARKETPLACE_LOCAL_BASE_URL) {
    expect(body).toEqual(readToolsPackages());
    expect(index).toEqual(readToolsIndex());
  }
});

test(localizedTitle("【可选静态 URL 与冒烟 / API】 MP-API-004 从源码目录读取完整目录", "MP-API-004 the source checkout contains a usable catalog"), () => {
  const index = readIndex();
  expect(Array.isArray(index)).toBe(true);
  expect(index.length).toBeGreaterThan(0);
  const packages = readPackages();
  expect(packages).toHaveProperty('cn');
  expect(packages).toHaveProperty('en');
  const tools = readToolsPackages();
  expect(Array.isArray(tools)).toBe(true);
  expect(tools.length).toBeGreaterThan(0);
});
