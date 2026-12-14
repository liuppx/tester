/**
 * book — 多集合索引一致性 (BK-DATA-029, 030, 031).
 */
import { localizedTitle } from '../../../shared/title';
import { existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { test, expect } from '../fixtures';
import { abs, readText, parseLinks, isInternalLink } from './helpers';

// BK-DATA-029
test(
  localizedTitle(
    '【多集合索引一致性 / DATA】 BK-DATA-029 yeying 总览表产品与单产品目录一一对应',
    'BK-DATA-029 yeying overview product table matches the 单产品 directory (bijection)',
  ),
  () => {
    const overview = readText('yeying/社区文档总览.md');
    const productRoot = existsSync(abs('yeying/product')) ? 'yeying/product' : 'yeying/夜莺社区/产品';
    const overviewPrefix = productRoot.replace(/^yeying\//, '');
    const tableFiles = new Set(
      parseLinks(overview)
        .map((link) => link.url.split('#')[0]!)
        .filter((url) => url.startsWith(`${overviewPrefix}/`) && url.endsWith('产品说明.md'))
        .map((url) => url.slice(overviewPrefix.length + 1)),
    );
    const diskFiles = new Set(
      readdirSync(abs(productRoot), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !['产品组合', '公共能力'].includes(entry.name))
        .flatMap((entry) =>
          readdirSync(abs(`${productRoot}/${entry.name}`))
            .filter((file) => file.endsWith('产品说明.md'))
            .map((file) => `${entry.name}/${file}`),
        ),
    );
    expect(diskFiles.size).toBe(9);
    // exact bijection — table entries and disk files are identical sets
    expect(tableFiles).toEqual(diskFiles);
  },
);

// BK-DATA-030
test(
  localizedTitle(
    '【多集合索引一致性 / DATA】 BK-DATA-030 payment 发布导航版本链接齐全',
    'BK-DATA-030 payment release-navigation versions are complete and current one is referenced',
  ),
  () => {
    const current = 'payment/docs/rails/card';
    const archive = 'payment/docs/archive/release-nav';
    const navs = [
      ...readdirSync(abs(current)).filter((f) => /^00-发布导航-v[\d.]+\.md$/.test(f)),
      ...readdirSync(abs(archive)).filter((f) => /^00-发布导航-v[\d.]+\.md$/.test(f)),
    ];
    // v1.0 … v2.2 → 13 versioned navigation files; old snapshots live in archive.
    expect(navs.length).toBeGreaterThanOrEqual(13);

    // The card-rail README references the current v2.2 navigation, which exists.
    const readme = readText(`${current}/README.md`);
    expect(readme).toContain('00-发布导航-v2.2.md');
    expect(existsSync(abs(`${current}/00-发布导航-v2.2.md`))).toBe(true);

    // links inside the current navigation resolve
    const navRel = `${current}/00-发布导航-v2.2.md`;
    const navText = readText(navRel);
    const baseDir = dirname(abs(navRel));
    const missing: string[] = [];
    for (const link of parseLinks(navText)) {
      if (!isInternalLink(link.url)) continue;
      const path = link.url.split('#')[0];
      if (!path) continue;
      if (!existsSync(resolve(baseDir, decodeURIComponent(path)))) missing.push(link.url);
    }
    expect(missing).toEqual([]);
  },
);

// BK-DATA-031
test(
  localizedTitle(
    '【多集合索引一致性 / DATA】 BK-DATA-031 payment 章节元信息/跨章索引引用一致',
    'BK-DATA-031 payment metadata table and cross-index reference real chapters',
  ),
  () => {
    const acquiring = 'payment/docs/rails/card';
    const missing: string[] = [];
    for (const rel of [`${acquiring}/章节元信息总表.md`, `${acquiring}/跨章索引.md`]) {
      const text = readText(rel);
      const baseDir = dirname(abs(rel));
      for (const link of parseLinks(text)) {
        if (!isInternalLink(link.url)) continue;
        const path = link.url.split('#')[0];
        if (!path) continue;
        if (!existsSync(resolve(baseDir, decodeURIComponent(path))))
          missing.push(`${rel} -> ${link.url}`);
      }
    }
    expect(missing).toEqual([]);
  },
);
