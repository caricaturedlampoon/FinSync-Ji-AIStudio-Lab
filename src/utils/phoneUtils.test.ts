import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSmsShareUrl,
  buildWhatsAppShareUrl,
  isValidIndianMobile,
  normalizeIndianMobile,
  sanitizePhoneDigits,
  toIndianWhatsAppDigits,
} from './phoneUtils';

describe('phoneUtils — Indian 10-digit mobile normalization & WhatsApp formatting', () => {
  it('validates strict 10-digit Indian mobiles starting with 6-9', () => {
    assert.equal(isValidIndianMobile('9876543210'), true);
    assert.equal(isValidIndianMobile('6000000001'), true);
    assert.equal(isValidIndianMobile('5876543210'), false);
    assert.equal(isValidIndianMobile('919876543210'), false);
    assert.equal(isValidIndianMobile('+919876543210'), false);
    assert.equal(isValidIndianMobile('12345'), false);
  });

  it('normalizes pasted +91, 91, or leading 0 phone numbers to strict 10-digit string', () => {
    assert.equal(normalizeIndianMobile('+91 98765-43210'), '9876543210');
    assert.equal(normalizeIndianMobile('09876543210'), '9876543210');
    assert.equal(normalizeIndianMobile('919876543210'), '9876543210');
    assert.equal(normalizeIndianMobile('9876543210'), '9876543210');
    assert.equal(normalizeIndianMobile('04412345678'), '');
    assert.equal(sanitizePhoneDigits('(+91) 987-654-3210'), '919876543210');
  });

  it('appends 91 internally ONLY when constructing WhatsApp URLs and leaves SMS clean', () => {
    assert.equal(toIndianWhatsAppDigits('9876543210'), '919876543210');
    assert.equal(toIndianWhatsAppDigits('+91 98765 43210'), '919876543210');
    assert.equal(toIndianWhatsAppDigits('invalid'), '');

    const waUrl = new URL(buildWhatsAppShareUrl('Please pay ₹500', '9876543210'));
    assert.equal(waUrl.hostname, 'api.whatsapp.com');
    assert.equal(waUrl.searchParams.get('phone'), '919876543210');
    assert.equal(waUrl.searchParams.get('text'), 'Please pay ₹500');

    const waNoPhone = new URL(buildWhatsAppShareUrl('Group summary', ''));
    assert.equal(waNoPhone.searchParams.get('phone'), null);
    assert.equal(waNoPhone.searchParams.get('text'), 'Group summary');

    const smsUrl = buildSmsShareUrl('Hi there', '+91 98765 43210');
    assert.equal(smsUrl.startsWith('smsto:9876543210?body='), true);
  });
});
