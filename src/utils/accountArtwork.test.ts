import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveAccountArtwork } from './accountArtwork';

test('account artwork maps canonical bank and wallet names to bundled assets', () => {
  assert.equal(resolveAccountArtwork({ name: 'State Bank of India', type: 'bank' })?.src, '/bank-logos/sbi.svg');
  assert.equal(resolveAccountArtwork({ name: 'Axis Bank Savings', type: 'bank' })?.src, '/bank-logos/axis.svg');
  assert.equal(resolveAccountArtwork({ name: 'Cash', type: 'cash' })?.src, '/bank-logos/cash.png');
  assert.equal(resolveAccountArtwork({ name: 'Pocket Wallet', type: 'wallet' })?.src, '/bank-logos/cash.png');
  assert.equal(resolveAccountArtwork({ name: 'Demat', type: 'demat' })?.src, '/bank-logos/demat.png');
});

test('credit artwork keeps branded suggestions and a generic fallback conservative', () => {
  assert.equal(resolveAccountArtwork({ name: 'Flipkart Axis Card', type: 'credit' })?.src, '/bank-logos/flipkart-axis.png');
  assert.equal(resolveAccountArtwork({ name: 'Axis RuPay Card', type: 'credit' })?.src, '/bank-logos/axis-rupay.png');
  assert.equal(resolveAccountArtwork({ name: 'Amazon Pay ICICI Card', type: 'credit' })?.src, '/bank-logos/amazon-pay-icici.png');
  assert.equal(resolveAccountArtwork({ name: 'My Card', type: 'credit' })?.src, '/bank-logos/customcreditcardlogo.png');
  assert.equal(resolveAccountArtwork({ name: 'My Bank', type: 'bank' }), null);
});

test('custom artwork remains local and is not replaced by issuer guessing', () => {
  assert.deepEqual(resolveAccountArtwork({ name: 'My Card', type: 'credit', customLogoUrl: 'data:image/png;base64,local' }), {
    src: 'data:image/png;base64,local', kind: 'credit', alt: 'My Card', isCustom: true,
  });
});
