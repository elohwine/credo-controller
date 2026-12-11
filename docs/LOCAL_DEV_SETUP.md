# Local Development Setup

This guide covers setting up the development environment with native Askar bindings for local development and testing.

## Prerequisites

### System Dependencies (Ubuntu/Debian)

```bash
# Update package list
sudo apt-get update

# Install build essentials and dependencies
sudo apt-get install -y \
  build-essential \
  python3 \
  python3-pip \
  pkg-config \
  libssl-dev \
  cmake \
  git \
  curl

# Verify installations
gcc --version
python3 --version
cmake --version
```

### System Dependencies (macOS)

```bash
# Install Xcode Command Line Tools
xcode-select --install

# Install Homebrew if not present
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

# Install dependencies
brew install cmake openssl pkg-config python3

# Verify installations
gcc --version
python3 --version
cmake --version
```

### System Dependencies (Windows)

```powershell
# Install Visual Studio Build Tools
# Download from: https://visualstudio.microsoft.com/downloads/
# Select "Desktop development with C++" workload

# Install Python 3
# Download from: https://www.python.org/downloads/

# Install CMake
choco install cmake

# Or download from: https://cmake.org/download/
```

## Node.js Setup

Ensure you have Node.js 20+ installed:

```bash
node --version  # Should be >= 20.0.0
```

If not, install via nvm:

```bash
# Install nvm
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash

# Install Node.js 20
nvm install 20
nvm use 20
```

## Project Setup

### 1. Clean Install

```bash
# Navigate to project
cd /path/to/credo-controller

# Remove existing node_modules and lock files
rm -rf node_modules
rm -f yarn.lock package-lock.json

# Install dependencies (this will trigger native builds)
yarn install --frozen-lockfile

# Apply patches
yarn postinstall
```

### 2. Rebuild Native Modules

If you encounter native binding errors:

```bash
# Rebuild all native modules
npm rebuild

# Or specifically rebuild Askar
npm rebuild @hyperledger/aries-askar-nodejs

# Or rebuild with verbose logging
npm rebuild @hyperledger/aries-askar-nodejs --verbose
```

### 3. Verify Installation

```bash
# Check if Askar loads correctly
node -e "const { ariesAskar } = require('@hyperledger/aries-askar-nodejs'); console.log('Askar version:', ariesAskar.version())"
```

Expected output:

```
Askar version: 0.2.3
```

## Build and Run

### Android overlay regression checks

The mobile app uses viewport-fixed, portalled Combobox dropdowns above nested
dialogs. Android safe-area publication skips unchanged inset callbacks and
replays the latest values after a full WebView page load. This avoids redundant
native-to-WebView calls and CSS writes during native inset dispatch.

Run the targeted checks from the repository root:

```bash
yarn test credo-ui/mobile/lib/theme/credentis-theme.test.ts --runInBand
cd credo-ui/mobile
npx tsc --noEmit --incremental false
cd android
./gradlew :app:testDebugUnitTest --tests com.credentis.mobile.SafeAreaInsetsStateTest
```

Desktop browser checks do not validate Android WebView rendering. For an APK
smoke test, rebuild and sync the web assets before building the native release.
Use `npm run android:release` from `credo-ui/mobile` with a reachable HTTPS API
URL. Install the resulting APK on the affected phone and verify:

### How a phone gets an update

The website updates on deploy. The phone does not, until it is running a build that contains the updater. That first build is still installed by hand, signed with the same key as the copies already on phones. After that:

- Screens and wording publish with `WEB_ONLY=1` and `MOBILE_RELEASE_TOKEN` set. The phone downloads them on the next open. No new APK, and no Play Store.
- A new install file (a plugin, a permission, the manifest) is published by the same release script when the token is set. The phone offers **Update the app** on every open until it is on that version (the offer is no longer limited to builds the screens need). Android asks the person to confirm once. It will not replace itself in silence: only a Play Store or device-management install can do that.
- `SKIP_VERSION_BUMP=1` keeps the current Android version and still publishes the screens. `MIN_NATIVE_VERSION_CODE` is the oldest install that may take that screens bundle. Leave it unset to use the version just built.
- The token is `MOBILE_RELEASE_TOKEN` on the API. It is not a worker login. Without it, the script still writes the APK and does not publish it.

On the phone, confirm:

- Jobs → New job → How will the client pay: the sheet and option list stay
  stable, and each payment term can be selected.
- Searchable people pickers and multi-select roles: search, scroll, selection,
  and dismissal still work, including with the keyboard open.
- Activity/job timeline → stage evidence/summary: the preview stays stable;
  closing it leaves the parent timeline visible and usable.
- Repeat after scrolling the sheet, rotating the phone, resuming the app, and
  reloading the WebView. Safe areas and close controls remain usable.

Record the APK version, Android version, and Android System WebView version
when reporting any remaining flicker. Passing builds and desktop checks alone
must not be reported as confirmation that the on-device issue is fixed.

### Development Mode

```bash
# Compile TypeScript and generate routes
yarn build

# Start development server with hot reload
yarn dev

# Or start with sample config
yarn start:dev
```

### Run Tests

```bash
# Run all tests
yarn test

# Run specific e2e test
npx jest tests/e2e/tenantIssuance.spec.ts --runInBand

# Run with coverage
yarn test --coverage
```

## Troubleshooting

### Issue: "No native build was found"

**Symptom:**

```
No native build was found for platform=linux arch=x64 runtime=node abi=127
```

**Solutions:**

1. **Check Node.js version compatibility:**

   ```bash
   node --version
   # Should be 20.x (stable LTS)
   ```

2. **Rebuild native modules:**

   ```bash
   npm rebuild --build-from-source
   ```

3. **Clear cache and reinstall:**

   ```bash
   rm -rf node_modules ~/.node-gyp ~/.npm/_cacache
   yarn cache clean
   yarn install
   ```

4. **Check build tools:**

   ```bash
   # Verify gcc/g++
   gcc --version
   g++ --version

   # Verify Python 3
   python3 --version
   ```

### Issue: "Cannot find module '@credo-ts/core'"

**Solution:**

```bash
# Ensure all dependencies are installed
yarn install

# Check for duplicate versions
yarn list @credo-ts/core

# Force resolution if needed (see package.json resolutions)
```

### Issue: Build fails with OpenSSL errors

**Ubuntu/Debian:**

```bash
sudo apt-get install -y libssl-dev
```

**macOS:**

```bash
brew install openssl
export OPENSSL_ROOT_DIR=$(brew --prefix openssl)
npm rebuild
```

### Issue: Python errors during build

**Ensure Python 3 is available as 'python':**

```bash
# Create symlink if needed
sudo ln -s /usr/bin/python3 /usr/bin/python

# Or set npm config
npm config set python python3
```

## Environment Configuration

Create a `.env` file in the project root:

```bash
# Copy sample
cp .env.sample .env

# Edit configuration
nano .env
```

Required environment variables:

```env
# Database paths
TENANT_DB_PATH=./data/tenants.db
OIDC_DB_PATH=./data/oidc.db

# Server config
PUBLIC_BASE_URL=http://localhost:3000
PORT=3000

# API Key (generate secure key)
API_KEY=your-secure-api-key-here

# Logging
LOG_LEVEL=debug

# OpenTelemetry (optional)
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

Jobs mailbox (optional, SGK): leave these unset to keep the mailbox off. With them set, the API reads
the mailbox every `MICROSOFT_GRAPH_POLL_SECONDS` and puts each new job mail under Waiting to be booked.
The setting names match the LDK website (the older `MS_GRAPH_*` names still work). Drafts and no-reply
or bounce mail are read but not turned into jobs. If some settings are missing, the API log at start-up
lists them by name.

The mailbox signs in once as itself. `GET /api/platform/job-intake/mail/microsoft/start` returns the
Microsoft address to open. The redirect lands on
`/api/platform/job-intake/mail/microsoft/callback`, which must be registered on the Entra app, and the
server keeps a refresh token so it can keep reading. The scopes are `User.Read`, `Mail.Read`,
`Mail.Send`, `Calendars.ReadWrite`, `BookingsAppointment.ReadWrite.All`, `Bookings.ReadWrite.All`, and
`offline_access`. The account that signs in must be the jobs mailbox. The token is never returned by
the API. An organisation that already has admin consent for application `Mail.Read` can leave the
mailbox unsigned-in; the app then signs in on its own. Do not reuse another company's app.

```env
MICROSOFT_GRAPH_TENANT_ID=<azure-tenant-id>
MICROSOFT_GRAPH_CLIENT_ID=<app-registration-client-id>
MICROSOFT_GRAPH_CLIENT_SECRET=<client-secret-value>
MICROSOFT_GRAPH_PRIMARY_MAILBOX=jobs@example.com
MICROSOFT_GRAPH_ORG_TENANT_ID=<organisation tenant id the jobs belong to>
MICROSOFT_GRAPH_MAIL_FOLDER=inbox
MICROSOFT_GRAPH_POLL_SECONDS=120
MICROSOFT_GRAPH_FIRST_SYNC_DAYS=14
```

Stuck jobs (SGK): the API checks once an hour. A field job that has stopped, is late, has nobody on it
after 24 hours, or has not moved for 48 hours, and a job waiting to be booked for 24 hours, is listed
under Needs attention. A step that says it is running but has not finished is stuck after 1 hour.
Owners and admins get one inbox card the first time it is seen. From 06:00 UTC there is one daily
summary of everything still stuck a day or more, and on Monday one weekly list instead of the daily
one. Those times are in the code (`JobAttentionService`), not settings. The cards use the same inbox
path as a finished job, so WhatsApp goes out only when that person already gets inbox alerts.

Friday site report (SGK): the same hourly check (`WeeklySiteReportService`) sends one report per organisation
per week from Friday 14:00 in the mailbox's local time (UK time when there is no mailbox; a server that was
down on Friday catches up on Saturday or Sunday). It is an email from the jobs mailbox to the owners and
admins, using the email saved on their People record or team contact, and an inbox card. Nothing is sent
until the jobs mailbox is signed in; the card still goes. A failed email is tried again on the next check.

## Database Initialization

```bash
# Create data directory
mkdir -p data

# Databases will be created automatically on first run
# Or manually initialize:
sqlite3 data/tenants.db < migrations/001_create_stores.sql
```

## IDE Setup

## Node.js Setup

Ensure you have Node.js 24+ installed (project baseline):

Install recommended extensions:
node --version # Should be >= 24.0.0

```bash
# Install Node.js 24
nvm install 24
nvm use 24
code --install-extension esbenp.prettier-vscode
# Or specifically rebuild Askar
npm rebuild @openwallet-foundation/askar-nodejs
```

# Or rebuild with verbose logging

npm rebuild @openwallet-foundation/askar-nodejs --verbose
Settings (`.vscode/settings.json`):

# Check if Askar loads correctly

node -e "const { askarNodeJS } = require('@openwallet-foundation/askar-nodejs'); console.log('Askar loaded:', !!askarNodeJS)"

```json
Askar loaded: true
   # Should be 24.x
  "editor.defaultFormatter": "esbenp.prettier-vscode",
# Verify Askar loads
node -e "console.log(!!require('@openwallet-foundation/askar-nodejs').askarNodeJS)"
# Expected: true
}
```

## Development Workflow

```bash
# 1. Start in dev mode with hot reload
yarn dev

# 2. In another terminal, run tests in watch mode
yarn test --watch

# 3. Make changes to src/

# 4. Regenerate routes after controller changes
yarn run tsoa
node ./scripts/patch-swagger.js

# 5. Or use full build
yarn build
```

## Performance Tips

### Faster Rebuilds

```bash
# Use ts-node-dev for hot reload (already configured in yarn dev)
yarn dev

# Or use nodemon
nodemon --exec ts-node src/index.ts
```

### Parallel Testing

```bash
# Run tests in parallel (default)
yarn test

# Run in band for debugging
yarn test --runInBand
```

## Next Steps

- Review [Docker Setup](../README.md#docker) for containerized deployment
- See [API Documentation](../src/routes/swagger.json) for endpoint details
- Check [Testing Guide](./TESTING.md) for test patterns

## Support

If you encounter issues:

1. Check GitHub Issues: https://github.com/elohwine/credo-controller/issues
2. Review Credo.js docs: https://credo.js.org/
3. Askar troubleshooting: https://github.com/hyperledger/aries-askar
