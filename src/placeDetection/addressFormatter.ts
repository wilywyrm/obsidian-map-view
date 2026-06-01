import type { GeocodedAddress } from './types';

export function formatAddress(address: GeocodedAddress): string {
    // Step 1: Build parts list
    const parts: string[] = [];
    const street = [address.housenumber, address.road]
        .filter(Boolean)
        .join(' ');
    if (street) parts.push(street);
    if (address.city) parts.push(address.city);
    if (address.country) parts.push(address.country);

    // Step 2: If parts empty, fall back to displayName (first 3 comma-delimited components)
    if (parts.length === 0) {
        if (address.displayName) {
            const components = address.displayName.split(', ');
            return components.slice(0, 3).join(', ');
        }
        return '';
    }

    return parts.join(', ');
}
