declare module "nodemailer" {
  export interface SendMailOptions {
    from?: string;
    to: string;
    subject: string;
    text?: string;
    html?: string;
  }
  export interface Transporter {
    sendMail(options: SendMailOptions): Promise<unknown>;
    close?(): void;
  }
  export function createTransport(config: {
    pool?: boolean;
    maxConnections?: number;
    maxMessages?: number;
    host: string;
    port: number;
    secure?: boolean;
    auth?: { user: string; pass: string };
  }): Transporter;
  export default { createTransport };
}
