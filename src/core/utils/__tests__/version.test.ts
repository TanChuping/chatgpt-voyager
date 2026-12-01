/**
 * Tests for version management utilities
 */
import { describe, expect, it } from 'vitest';

import {
  EXTENSION_VERSION,
  applyMigrations,
  compareVersions,
  getCompatibilityInfo,
  isSupportedFormat,
} from '../version';

describe('Version Management', () => {

  describe('compareVersions', () => {
    it('should compare major versions', () => {
      expect(compareVersions('2.0.0', '1.0.0')).toBeGreaterThan(0);
      expect(compareVersions('1.0.0', '2.0.0')).toBeLessThan(0);
      expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    });

    it('should compare minor versions', () => {
      expect(compareVersions('1.2.0', '1.1.0')).toBeGreaterThan(0);
      expect(compareVersions('1.1.0', '1.2.0')).toBeLessThan(0);
      expect(compareVersions('1.1.0', '1.1.0')).toBe(0);
    });

    it('should compare patch versions', () => {
      expect(compareVersions('1.0.2', '1.0.1')).toBeGreaterThan(0);
      expect(compareVersions('1.0.1', '1.0.2')).toBeLessThan(0);
      expect(compareVersions('1.0.1', '1.0.1')).toBe(0);
    });

    it('should handle prerelease versions', () => {
      expect(compareVersions('1.0.0', '1.0.0-beta')).toBeGreaterThan(0);
      expect(compareVersions('1.0.0-beta', '1.0.0')).toBeLessThan(0);
      expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.1')).toBeGreaterThan(0);
    });

    it('should throw on invalid versions', () => {
      expect(() => compareVersions('invalid', '1.0.0')).toThrow();
      expect(() => compareVersions('1.0.0', 'invalid')).toThrow();
    });
  });

  describe('isSupportedFormat', () => {
    it('should recognize supported formats', () => {
      expect(isSupportedFormat('gpt-voyager.folders.v1')).toBe(true);
    });

    it('should reject unsupported formats', () => {
      expect(isSupportedFormat('unknown.format')).toBe(false);
      expect(isSupportedFormat('gpt-voyager.folders.v2')).toBe(false);
      expect(isSupportedFormat('')).toBe(false);
    });
  });

  describe('getCompatibilityInfo', () => {
    it('should return compatible info for valid versions', () => {
      const info = getCompatibilityInfo('0.7.5', 'gpt-voyager.folders.v1');
      expect(info.compatible).toBe(true);
      expect(info.currentVersion).toBe(EXTENSION_VERSION);
      expect(info.importVersion).toBe('0.7.5');
      expect(info.formatVersion).toBe('gpt-voyager.folders.v1');
      expect(info.minRequiredVersion).toBe('0.7.0');
      expect(info.reason).toBeUndefined();
    });

    it('should return incompatible info for old versions', () => {
      const info = getCompatibilityInfo('0.6.0', 'gpt-voyager.folders.v1');
      expect(info.compatible).toBe(false);
      expect(info.reason).toContain('below minimum required version');
    });

    it('should return incompatible info for unsupported formats', () => {
      const info = getCompatibilityInfo('1.0.0', 'unknown.format');
      expect(info.compatible).toBe(false);
      expect(info.reason).toContain('Unsupported format version');
    });

    it('should handle invalid version strings', () => {
      const info = getCompatibilityInfo('invalid', 'gpt-voyager.folders.v1');
      expect(info.compatible).toBe(false);
      expect(info.reason).toContain('Invalid version format');
    });
  });

  describe('applyMigrations', () => {
    it('should return data unchanged when no migrations apply', () => {
      const data = { test: 'data' };
      const result = applyMigrations(data, '0.7.0');
      expect(result.data).toEqual(data);
      expect(result.migrationsApplied).toHaveLength(0);
    });

    // Note: Add specific migration tests when migrations are implemented
  });

  describe('Edge Cases', () => {
    it('should handle version comparison edge cases', () => {
      expect(compareVersions('0.0.1', '0.0.0')).toBeGreaterThan(0);
      expect(compareVersions('10.0.0', '9.9.9')).toBeGreaterThan(0);
      expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0);
    });

    it('should handle prerelease comparison edge cases', () => {
      expect(compareVersions('1.0.0-alpha', '1.0.0-alpha')).toBe(0);
      expect(compareVersions('1.0.0-beta', '1.0.0-alpha')).toBeGreaterThan(0);
    });
  });

  describe('Real-world Scenarios', () => {

    it('should prevent imports from future versions gracefully', () => {
      // This test ensures we don't break if someone tries to import from a newer version
      // The system should handle it gracefully (though we may want to add warnings)
      const futureVersion = '99.0.0';
      const info = getCompatibilityInfo(futureVersion, 'gpt-voyager.folders.v1');
      expect(info.compatible).toBe(true); // Future versions are compatible
    });
  });
});
