import React from 'react'
import { getBeaconMessages, resolveBeaconLang } from '@ecadlabs/beacon-types'
import { WalletsProps } from '../../ui/common'
import { Wallet } from '../wallet'
import { useBeaconUiAction } from '../../actions/useBeaconUiAction'

interface IntlWithListFormat {
  ListFormat?: new (
    locales?: string | string[],
    options?: { style?: 'long' | 'short' | 'narrow'; type?: 'conjunction' | 'disjunction' | 'unit' }
  ) => { format: (list: string[]) => string }
}

const formatWalletDescriptions = (descriptions: string[]): string => {
  if (descriptions.length <= 1) {
    return descriptions[0] ?? ''
  }
  const lang = resolveBeaconLang()
  const intlWithListFormat = (typeof Intl !== 'undefined' ? Intl : undefined) as
    IntlWithListFormat | undefined
  if (!lang.toLowerCase().startsWith('en') && intlWithListFormat?.ListFormat) {
    try {
      return new intlWithListFormat.ListFormat(lang, {
        style: 'short',
        type: 'conjunction'
      }).format(descriptions)
    } catch {
      // Fall back to default joiner
    }
  }

  return descriptions.join(' & ')
}

const Wallets: React.FC<WalletsProps> = (props: WalletsProps) => {
  const { ui } = getBeaconMessages()
  const otherLabel = props.isMobile ? ui.pairWalletOnAnotherDevice : ui.showQrCode
  const other = useBeaconUiAction('button', { type: 'pairing/showQrChoice' }, props.onClickOther, {
    label: otherLabel
  })

  return (
    <div className="wallets-list-main-wrapper">
      <div className="wallets-list-wrapper">
        {props.wallets.map((wallet) => (
          <Wallet
            key={wallet.id}
            id={wallet.id}
            disabled={props.disabled}
            name={wallet.name}
            description={formatWalletDescriptions(wallet.descriptions)}
            image={wallet.image}
            small={props.small}
            onClick={() => props.onClickWallet(wallet.id)}
          />
        ))}
      </div>
      <button type="button" className="wallets-button" {...other}>
        {otherLabel}
      </button>
    </div>
  )
}

export { Wallets }
