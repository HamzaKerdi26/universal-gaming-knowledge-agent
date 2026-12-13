import react from '@vitejs/plugin-react'
import { isIP } from 'node:net'
import { defineConfig, type Plugin } from 'vite'

function ipv6Groups(hostname: string): number[] | undefined {
  let address = hostname.replace(/^\[|\]$/g, '')
  if (isIP(address) !== 6) return undefined

  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':')
    const ipv4Address = address.slice(lastColon + 1)
    if (isIP(ipv4Address) !== 4) return undefined
    const octets = ipv4Address.split('.').map(Number)
    const upperGroup = ((octets[0] << 8) | octets[1]).toString(16)
    const lowerGroup = ((octets[2] << 8) | octets[3]).toString(16)
    address = `${address.slice(0, lastColon + 1)}${upperGroup}:${lowerGroup}`
  }

  const sections = address.split('::')
  if (sections.length > 2) return undefined
  const left = sections[0] ? sections[0].split(':') : []
  const right = sections.length === 2 && sections[1] ? sections[1].split(':') : []
  const missingGroups = 8 - left.length - right.length
  if (
    (sections.length === 1 && missingGroups !== 0) ||
    (sections.length === 2 && missingGroups < 1)
  ) {
    return undefined
  }

  const groups = [...left, ...Array(missingGroups).fill('0'), ...right]
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[\da-f]{1,4}$/i.test(group))
  ) {
    return undefined
  }
  return groups.map((group) => Number.parseInt(group, 16))
}

function isUnsafeMappedIpv4(hostname: string): boolean {
  const groups = ipv6Groups(hostname)
  if (
    !groups ||
    groups.slice(0, 5).some((group) => group !== 0) ||
    groups[5] !== 0xffff
  ) {
    return false
  }

  const firstIpv4Octet = groups[6] >> 8
  const isUnspecifiedIpv4 = groups[6] === 0 && groups[7] === 0
  return firstIpv4Octet === 127 || isUnspecifiedIpv4
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return (
    normalized === 'localhost' ||
    normalized === '0.0.0.0' ||
    normalized === '::' ||
    normalized === '::1' ||
    (isIP(normalized) === 4 && Number(normalized.split('.')[0]) === 127) ||
    isUnsafeMappedIpv4(normalized)
  )
}

export function validateApiBaseUrl(
  value: string | undefined,
  isProduction = true,
): void {
  const apiBaseUrl = value?.trim() ?? ''
  if (!apiBaseUrl) {
    throw new Error(
      'Production build requires VITE_API_BASE_URL. Set VITE_API_BASE_URL in frontend/.env (or your CI environment) before running `vite build`. Example: VITE_API_BASE_URL=https://your-backend-api.example.com/api'
    )
  }
  let parsed: URL
  try {
    parsed = new URL(apiBaseUrl)
  } catch {
    throw new Error('VITE_API_BASE_URL must be a valid absolute http(s) URL.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('VITE_API_BASE_URL must use http or https protocol.')
  }
  if (!parsed.pathname.replace(/\/+$/, '').endsWith('/api')) {
    throw new Error('VITE_API_BASE_URL must end in /api.')
  }
  if (isProduction && isLocalHostname(parsed.hostname)) {
    throw new Error('VITE_API_BASE_URL must not point to localhost in production builds.')
  }
  if (isProduction && parsed.protocol !== 'https:') {
    throw new Error('VITE_API_BASE_URL must use HTTPS in production builds.')
  }
}

const validateViteEnv = (): Plugin => ({
  name: 'validate-vite-env',
  configResolved(config) {
    if (config.command === 'build' && config.mode !== 'development') {
      validateApiBaseUrl(config.env.VITE_API_BASE_URL, true)
    }
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), validateViteEnv()],
})
