declare module "nodemailer" {
  export interface Transporter {
    sendMail(options: {
      from?: string;
      to: string;
      subject: string;
      text?: string;
      html?: string;
    }): Promise<unknown>;
  }
  export function createTransport(config: {
    host: string;
    port: number;
    secure?: boolean;
    auth?: { user: string; pass: string };
  }): Transporter;
  export default { createTransport };
}
