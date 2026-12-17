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

  // ---- 4. KoSIT XRechnung schematron package (BR-DE rules) ----
  // The versioned Maven package URL is documented in the scenarios.xml of
  // the validator configuration downloaded above.
  try {
    const zip = path.join(DL, 'xrechnung-schematron.zip');
    await get(
      'https://projekte.kosit.org/api/v4/projects/356/packages/maven/de/xeinkauf/xrechnung-3.0.2-schematron/2.6.0/xrechnung-3.0.2-schematron-2.6.0.zip',
      zip
    );
    unzip(zip, path.join(DATA, 'xrechnung-schematron'));
    console.log('XRechnung schematron extracted');
  } catch (e) {
    console.error('WARN: XRechnung schematron download failed: ' + e.message);
  }

  // ---- 5. ZUGFeRD 2.x official example files ----
  // From the mustangproject repository (ZF252_Beispiele).
  try {
    const zfBase =
      'https://raw.githubusercontent.com/ZUGFeRD/mustangproject/master/library/src/test/resources/ZF252_Beispiele';
    const zfFiles = {
      'ZF2-MINIMUM.xml': '0.%20MINIMUM/MINIMUM_Rechnung/MINIMUM_Rechnung.xml',
      'ZF2-BASICWL.xml': '1.%20BASIC%20WL/BASIC-WL_Einfach/BASIC-WL_Einfach.xml',
      'ZF2-E01.xml': '3.%20EN16931/E01_1_Teilrechnung/E01_01_1_Teilrechnung.xml',
      'ZF2-E05.xml': '3.%20EN16931/E05_Einfach/E05_01_Einfach.xml',
      'XRECHNUNG_Einfach.ubl.xml':
        '../XRECHNUNG_Einfach.ubl.xml',
    };
    fs.mkdirSync(path.join(DATA, 'zugferd'), { recursive: true });
    for (const [name, rel] of Object.entries(zfFiles)) {
      await get(`${zfBase}/${rel}`, path.join(DATA, 'zugferd', name));
    }
    console.log('ZUGFeRD samples downloaded');
  } catch (e) {
    console.error('WARN: ZUGFeRD sample download failed: ' + e.message);
  }

  // ---- 6. ebInterface 6p0 (Austrian eRechnung) ----
  try {
    const ebiBase =
      'https://raw.githubusercontent.com/austriapro/ebinterface-standards/master/schemas/ebInterface6p0';
    fs.mkdirSync(path.join(DATA, 'ebinterface', '6p0'), { recursive: true });
    const ebiFiles = {
      'Invoice.xsd': 'Invoice.xsd',
      'sample_dokumentation.xml': 'samples/ebinterface_6p0_sample_dokumentation.xml',
      'sample_more_consistent.xml': 'samples/ebinterface_6p0_sample_more_consistent.xml',
      'sample_ecosio_invalid.xml': 'samples/ebinterface_6p0_sample_ecosio_invalid.xml',
    };
    for (const [name, rel] of Object.entries(ebiFiles)) {
      await get(`${ebiBase}/${rel}`, path.join(DATA, 'ebinterface', '6p0', name));
    }
    console.log('ebInterface 6p0 downloaded');
  } catch (e) {
    console.error('WARN: ebInterface download failed: ' + e.message);
  }

  console.log('\nDone. Contents:');
  for (const d of ['xrechnung', 'xrechnung-schematron', 'facturx', 'en16931', 'zugferd', 'ebinterface']) {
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
