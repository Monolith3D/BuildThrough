export interface QrCodeOptions {
  type: 'svg';
  margin: number;
  color: {
    dark: string;
    light: string;
  };
}

export function toString(value: string, options: QrCodeOptions): Promise<string> | string;

declare const QRCode: {
  toString: typeof toString;
};

export default QRCode;
