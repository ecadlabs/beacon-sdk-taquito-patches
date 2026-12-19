import type { ReactNode } from 'react'
import {
  NetworkType,
  AnalyticsInterface,
  WalletInfo,
  WalletConnectPairingFailureReason,
  WalletConnectPairingResult
} from '@ecadlabs/beacon-types'
import { MergedWallet } from '../utils/wallets'
import type { BeaconUiAction } from '../actions/registry'

export type WalletConnectSyncCode = WalletConnectPairingResult | string

// ALERT

export enum AlertState {
  TOP_WALLETS = 'top-wallets',
  WALLETS = 'wallets',
  INSTALL = 'install',
  QR = 'qr'
}

export interface AlertButton {
  text: string
  style?: 'solid' | 'outline'
  actionCallback?(): Promise<void>
}

export interface AlertConfig {
  title: string
  body?: string
  data?: string
  timer?: number
  buttons?: AlertButton[]
  pairingPayload?: PairingPayload
  closeButtonCallback?: () => void
  disclaimerText?: string
  analytics?: AnalyticsInterface
  featuredWallets?: string[]
}

export interface ConfigurableAlertProps extends Omit<AlertConfig, 'closeButtonCallback'> {
  open: boolean
  onClose: () => void
  closeOnBackdropClick: boolean
}

export interface AlertProps {
  open: boolean
  showMore?: boolean
  extraContent?: ReactNode
  loading?: boolean
  onCloseClick: () => void
  onClickShowMore?: () => void
  onBackClick?: () => void
  closeOnBackdropClick: boolean
}

export interface PairingPayload {
  p2pSyncCode: Promise<string>
  postmessageSyncCode: Promise<string>
  walletConnectSyncCode: PromiseLike<WalletConnectSyncCode>
  networkType: NetworkType
}

export interface PairOtherProps {
  walletList: MergedWallet[]
  p2pPayload: Promise<string>
  wcPayload: PromiseLike<WalletConnectSyncCode>
  onClickLearnMore?: () => void
}

export interface QRProps {
  isWalletConnect: boolean
  isMobile: boolean
  walletName: string
  code: string
  onClickLearnMore?: () => void
  onClickQrCode?: () => void
}

export interface QRCodeProps {
  wallet?: MergedWallet
  isWCWorking: boolean
  wcFailureReason?: WalletConnectPairingFailureReason
  isMobile: boolean
  qrCode?: string
  defaultPairing?: Promise<string>
  handleIsLoading: (isLoading: boolean) => void
}

export interface WCInitErrorProps {
  title?: string
  reason?: WalletConnectPairingFailureReason
}

export interface InfoProps {
  title: string
  description?: ReactNode
  data?: string
  icon?: ReactNode
  border?: boolean
  iconBadge?: boolean
  bigIcon?: boolean
  buttons?: {
    label: string
    type: 'primary' | 'secondary'
    /** What the button does, as an action anyone can dispatch. */
    action: BeaconUiAction
    onClick: () => unknown
  }[]
  downloadLink?: { url: string; label: string }
  onShowQRCodeClick?: (() => void) | (() => Promise<void>)
}

// WALLETS

export interface TopWalletsProps {
  wallets: MergedWallet[]
  onClickWallet: (id: string) => void
  otherWallets?: { images: string[]; onClick: () => void }
  disabled?: boolean
  isMobile: boolean
}

export interface WalletProps {
  id: string
  name: string
  image: string
  description?: string
  small?: boolean
  mobile?: boolean
  onClick: () => void
  tags?: string[]
  disabled?: boolean
}

export interface WalletsProps {
  wallets: MergedWallet[]
  onClickWallet: (id: string) => void
  onClickOther: () => void
  isMobile: boolean
  small?: boolean
  disabled?: boolean
}

// TOAST

export interface ToastAction {
  text: string
  isBold?: boolean
  actionText?: string
  actionLogo?: 'external'
  actionCallback?(): Promise<void>
}

export interface ToastConfig {
  body: string
  timer?: number
  forceNew?: boolean
  state: 'prepare' | 'loading' | 'acknowledge' | 'finished'
  actions?: ToastAction[]
  walletInfo?: WalletInfo
  openWalletAction?(): Promise<void>
}

export interface ToastProps {
  label: string
  open: boolean
  state?: ToastConfig['state']
  onClickClose: () => void
  actions?: {
    text: string
    isBold?: boolean
    actionText?: string
    actionCallback?: () => void
  }[]
  walletInfo?: {
    deeplink?: string
    icon?: string
    name: string
    type?: string
  }
  openWalletAction?: () => void
}
