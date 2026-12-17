#!/usr/bin/env node
'use strict';
/**
 * Downloads real-world e-invoicing validation artifacts (zero dependencies,
 * Node builtins + system unzip). Everything lands under tests/data/.
 *
 * Sources:
 *  - KoSIT validator-configuration-xrechnung (XRechnung XSDs + Schematron)
 *  - FNFE-MVE FACTUR-X / ZUGFeRD (CII XSD + Schematron + samples)
 *  - ConnectingEurope/eInvoicing-EN16931 (rules + conformance test XMLs)
 */
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execSync } = require('child_process');

const DATA = path.join(__dirname, '..', 'tests', 'data');
const DL = path.join(DATA, 'downloads');

function get(url, dest) {
  return new Promise((resolve, reject) => {
    console.log('GET ' + url);
    const follow = (u, redirects) => {
      if (redirects > 8) return reject(new Error('too many redirects'));
      https
        .get(u, { headers: { 'User-Agent': 'schematronxsdjs-fetch/1.0' } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const next = new URL(res.headers.location, u).toString();
            return follow(next, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode} for ${u}`));
          }
          const out = fs.createWriteStream(dest);
          res.pipe(out);
          out.on('finish', () => out.close(resolve));
          out.on('error', reject);
        })
        .on('error', reject);
    };
    follow(url, 0);
  });
}

function ghApi(repo) {
  return new Promise((resolve, reject) => {
    https
      .get(
        `https://api.github.com/repos/${repo}/releases/latest`,
        { headers: { 'User-Agent': 'schematronxsdjs-fetch/1.0', Accept: 'application/vnd.github+json' } },
        (res) => {
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(e);
            }
          });
        }
      )
      .on('error', reject);
  });
}

async function downloadLatestReleaseAsset(repo, assetPattern, destName) {
  const rel = await ghApi(repo);
  if (!rel.assets) throw new Error(`no releases for ${repo}: ${rel.message || '?'}`);
  const asset = rel.assets.find((a) => a.name.match(assetPattern));
  if (!asset) {
    throw new Error(
      `no asset matching ${assetPattern} in ${repo} latest (${rel.tag_name}); assets: ${rel.assets.map((a) => a.name).join(', ')}`
    );
  }
  const dest = path.join(DL, destName || asset.name);
  if (fs.existsSync(dest) && fs.statSync(dest).size === asset.size) {
    console.log('already present: ' + dest);
    return dest;
  }
  await get(asset.browser_download_url, dest);
  return dest;
}

function unzip(zip, into) {
  fs.mkdirSync(into, { recursive: true });
  execSync(`unzip -o -q '${zip}' -d '${into}'`);
}

async function main() {
  fs.mkdirSync(DL, { recursive: true });

  // ---- 1. KoSIT XRechnung validator configuration ----
  try {
    const zip = await downloadLatestReleaseAsset(
      'itplr-kosit/validator-configuration-xrechnung',
      /\.zip$/,
      'kosit-xrechnung.zip'
    );
    unzip(zip, path.join(DATA, 'xrechnung'));
    console.log('XRechnung configuration extracted');
  } catch (e) {
    console.error('WARN: XRechnung download failed: ' + e.message);
  }

  // ---- 2. Factur-X / ZUGFeRD ----
  try {
    const zip = await downloadLatestReleaseAsset(
      'FNFE-MVE/FACTUR-X',
      /\.zip$/,
      'factur-x.zip'
    );
    unzip(zip, path.join(DATA, 'facturx'));
    console.log('Factur-X extracted');
  } catch (e) {
    console.error('WARN: Factur-X download failed: ' + e.message);
  }

  // ---- 3. EN16931 rules + test suite (git clone, shallow) ----
  const en16931 = path.join(DATA, 'en16931');
  if (!fs.existsSync(en16931)) {
    try {
      execSync(
        `git clone --depth 1 https://github.com/ConnectingEurope/eInvoicing-EN16931.git '${en16931}'`,
        { stdio: 'pipe' }
      );
      console.log('EN16931 cloned');
    } catch (e) {
      console.error('WARN: EN16931 clone failed: ' + e.message);
    }
  } else {
    console.log('EN16931 already present');
  }

  console.log('\nDone. Contents:');
  for (const d of ['xrechnung', 'facturx', 'en16931']) {
    const p = path.join(DATA, d);
    if (fs.existsSync(p)) {
      console.log(`  ${d}: ${execSync(`find '${p}' -type f | wc -l`).toString().trim()} files`);
    } else {
      console.log(`  ${d}: MISSING`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
