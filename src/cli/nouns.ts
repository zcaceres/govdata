import type {
  AuthRequirement,
  EndpointSummary,
  OutputFormat,
  PaginationSpec,
  ParamDescriptor,
  SourceSummary,
} from '../query/nouns.ts';
import type { DataSourceName, EndpointName } from '../shared/types.ts';

export type CliExitCode = 0 | 1 | 2 | 3;

export type CliOutcome = {
  readonly exitCode: CliExitCode;
  readonly stdout: string;
  readonly stderr: string;
};

export type RawCliFlag = {
  readonly rawFlag: string;
  readonly name: string;
  readonly value?: string;
  readonly hasExplicitValue: boolean;
};

export type CliCommand =
  | { readonly kind: 'version' }
  | { readonly kind: 'help'; readonly level: 'top'; readonly json: boolean }
  | { readonly kind: 'help'; readonly level: 'source'; readonly source: string; readonly json: boolean }
  | {
      readonly kind: 'help';
      readonly level: 'endpoint';
      readonly source: string;
      readonly endpoint: string;
      readonly json: boolean;
    }
  | {
      readonly kind: 'query';
      readonly source: string;
      readonly endpoint: string;
      readonly rawFlags: readonly RawCliFlag[];
      readonly format: OutputFormat;
      readonly quiet: boolean;
      readonly all: boolean;
      readonly maxPages?: number;
    };

export type CliParseError = {
  readonly message: string;
  readonly nextStep?: string;
};

export type TopHelpJson = {
  readonly name: 'govdata';
  readonly version: string;
  readonly sources: readonly SourceSummary[];
};

export type SourceHelpJson = {
  readonly source: DataSourceName;
  readonly aliases: readonly string[];
  readonly auth: AuthRequirement;
  readonly endpoints: readonly EndpointSummary[];
};

export type EndpointHelpJson = {
  readonly source: DataSourceName;
  readonly endpoint: EndpointName;
  readonly description: string;
  readonly pagination: PaginationSpec | null;
  readonly params: readonly ParamDescriptor[];
  readonly responseFields: readonly string[];
};

export type FormatCliErrorOptions = {
  readonly suggestion?: string;
  readonly nextStep?: string;
  readonly secrets?: readonly string[];
};
