export const complianceDocs = {
  cookies: {
    title: "Cookie Banner & Cookie Policy",
    content: `
      <h2>Cookie Consent & Local State Storage</h2>
      <p>This Progressive Web Application (Antigravity) uses <strong>Local Storage</strong> and <strong>IndexedDB</strong> on your device instead of traditional HTTP cookies to preserve application state, settings, and EOD sheets across sessions. This allows the application to work completely offline in low-connectivity floor environments.</p>
      
      <h3>1. What Data is Stored Locally?</h3>
      <ul>
        <li><strong>Authentication Hash:</strong> A cryptographically secured hash of your login PIN (stored locally on your browser to authorize access to the device's offline database).</li>
        <li><strong>EOD Sheet State:</strong> Departmental takings, vouchers list, salon figures, and card transactions recorded by managers.</li>
        <li><strong>Preferences:</strong> Active display configurations and system theme choices.</li>
      </ul>

      <h3>2. Privacy Control</h3>
      <p>Because all data remains strictly on your device's browser sandbox, no tracking cookies, analytics cookies, or advertisements are loaded. No personal data or financial metrics are ever transmitted to third-party services.</p>
      
      <h3>3. Consent and Data Removal</h3>
      <p>By using the application, you consent to this local browser storage. You can wipe all data, cookies, and local database sheets instantly at any time from the <strong>Data Management</strong> menu or by clearing your browser cache.</p>
    `
  },
  terms: {
    title: "Terms of Service",
    content: `
      <h2>Terms of Service & Liability Limitations</h2>
      <p>Welcome to Antigravity. By accessing or using this system, you agree to comply with and be bound by the following terms.</p>
      
      <h3>1. Intended Use</h3>
      <p>This software is a client-side calculation utility designed to assist hospitality floor managers in daily banking reconciliations, departmental voucher offsets, and discrepancy diagnostics. It is not an official tax, auditing, or certified accounting software.</p>

      <h3>2. Manual Data Overrides & User Responsibility</h3>
      <p>The system relies entirely on figures entered by the user (including EPOS reports, Rezlynx transaction totals, and physical cash counts). Managers are responsible for validating the accuracy of all manual inputs. The proportional voucher deduction calculations are performed mathematically as per user-specified configuration, and final accounting submissions must be audited by qualified personnel before transfer to general ledgers.</p>

      <h3>3. Limitation of Liability</h3>
      <p>Under no circumstances shall the creators or operators of Antigravity be liable for accounting variances, banking discrepancies, double-entry errors, data loss due to browser storage clearings, or financial penalties resulting from incorrect reconciliation records.</p>
      
      <h3>4. Modifications</h3>
      <p>These terms may be updated concurrently with operational requirement modifications. Updates will be visible on the main page footer.</p>
    `
  },
  privacy: {
    title: "Privacy Policy",
    content: `
      <h2>Privacy Policy</h2>
      <p>Your privacy is our core priority. Antigravity is engineered to be fully self-contained and run locally in your web browser.</p>

      <h3>1. Zero Data Exfiltration</h3>
      <p>We do not collect, monitor, store, or transmit your financial data, departmental totals, voucher records, PINs, or device configuration metrics to any remote server or third-party service. <strong>All calculations and data operations occur strictly on your local hardware.</strong></p>

      <h3>2. Storage Security</h3>
      <p>Data stored in local browser state is encrypted using on-device security keys derived from your manager PIN. While this prevents simple access to device storage, users are advised to lock their device screens and clear browser data if disposing of the device.</p>

      <h3>3. Third-Party Links & Services</h3>
      <p>The application operates fully offline and does not contain external analytics, trackers, Google Analytics, or social sharing hooks. Your offline work is 100% private.</p>

      <h3>4. Contact & Compliance</h3>
      <p>For regulatory or developer inquiries regarding local sandboxed storage compliance, please contact your systems auditor.</p>
    `
  },
  accessibility: {
    title: "Accessibility Statement",
    content: `
      <h2>Accessibility Statement</h2>
      <p>We want this application to be accessible and usable for all floor managers, auditors, and staff members, particularly in high-contrast, fast-paced, and physically demanding hospitality environments.</p>

      <h3>1. WCAG 2.1 AA Compliance Goals</h3>
      <p>We have targeted Web Content Accessibility Guidelines (WCAG) 2.1 Level AA conformance across our interface structure:</p>
      <ul>
        <li><strong>Color Contrast:</strong> High-contrast HSL color system optimized for legibility in both brightly-lit reception desks and dimly-lit cellar bars.</li>
        <li><strong>Keyboard Navigation:</strong> Full accessibility to input fields, buttons, and sliding modules using only keyboard navigation (<kbd>Tab</kbd>, <kbd>Enter</kbd>, <kbd>Space</kbd>).</li>
        <li><strong>Layout Guardrails:</strong> Large touch targets on the PIN-pad and inputs to facilitate rapid tablet entry on-the-move.</li>
        <li><strong>No Text Input in Numeric Fields:</strong> Automated keyboard selectors and filters prevent incorrect characters, aiding cognitive ease of entry.</li>
      </ul>

      <h3>2. Screen Reader Compatibility</h3>
      <p>All core input fields are annotated with appropriate semantic attributes, labels, and aria-describedby definitions to ensure screen readers can read table headers and balances.</p>

      <h3>3. Feedback</h3>
      <p>If you encounter visual, auditory, or motor accessibility barriers while reconciliating, please report them to your site administrator for future theme customizations.</p>
    `
  }
};
