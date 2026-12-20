const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');

async function main() {
  const projectRoot = path.resolve(__dirname, '..');
  const releaseDir = path.join(projectRoot, 'release-installer');
  const pfxPath = path.join(projectRoot, 'desktop', 'certs', 'tijori-partner.pfx');
  const pfxPassword = process.env.CERT_PASSWORD || 'Tijori123!';

  // Find MSIX file in release-installer
  if (!fs.existsSync(releaseDir)) {
    console.error('Release installer directory does not exist:', releaseDir);
    process.exit(1);
  }

  const msixFiles = fs.readdirSync(releaseDir).filter((file) => file.endsWith('.msix'));
  if (msixFiles.length === 0) {
    console.error('No .msix files found in', releaseDir);
    process.exit(1);
  }

  // Find modern signtool via app-builder-lib windows kit bundle
  let signtoolPath = null;
  try {
    const { getWindowsKitsBundle } = require('app-builder-lib/out/toolsets/windows.js');
    const bundle = await getWindowsKitsBundle({ winCodeSign: '1.1.0', arch: 1 });
    const candidate = path.join(bundle.kit, 'signtool.exe');
    if (fs.existsSync(candidate)) {
      signtoolPath = candidate;
    }
  } catch (err) {
    console.warn('Could not resolve kit bundle dynamically:', err.message);
  }

  if (!signtoolPath) {
    const fallback = path.join(
      process.env.LOCALAPPDATA || 'C:\\Users\\HP\\AppData\\Local',
      'electron-builder\\Cache\\win-codesign@1.1.0\\windows-kits-bundle-10_0_26100_0-1pell\\x64\\signtool.exe'
    );
    if (fs.existsSync(fallback)) {
      signtoolPath = fallback;
    }
  }

  if (!signtoolPath) {
    console.error('Could not find modern Windows SDK signtool.exe with AppX/MSIX support.');
    process.exit(1);
  }

  console.log('Using SignTool:', signtoolPath);

  for (const msixName of msixFiles) {
    const msixPath = path.join(releaseDir, msixName);
    console.log(`Signing MSIX: ${msixName} with certificate: ${pfxPath}`);

    const args = [
      'sign',
      '/fd', 'SHA256',
      '/f', pfxPath,
      '/p', pfxPassword,
      msixPath,
    ];

    try {
      const output = execFileSync(signtoolPath, args, { encoding: 'utf8' });
      console.log(output);
      console.log(`Successfully signed: ${msixName}`);
    } catch (err) {
      console.error(`Failed to sign ${msixName}:`, err.message);
      if (err.stdout) console.log(err.stdout);
      if (err.stderr) console.error(err.stderr);
      process.exit(1);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
