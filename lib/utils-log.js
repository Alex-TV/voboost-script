// Log message constants for utils.js

export const ERROR = {
    CONFIG_LOAD_FAILED: 'Config loading failed:',
    FIELD_VALUE_SET: 'Unable to set field value:',
    FIELD_VALUE_GET: 'Unable to get field value:',
    CONTEXT_GET_FAILED: 'Error getting context from ActivityThread:',
    CONTEXT_UNAVAILABLE: 'Unable to get Context',
    REGISTER_CLASS_FAILED: 'Java.registerClass failed, using fallback:',
    REGISTER_CLASS_FALLBACK_FAILED: 'Fallback registerClass also failed:',
    USER_CONFIG_SAVE_FAILED: 'Failed to save user config:',
    USER_CONFIG_LOAD_FAILED: 'Failed to load user config:',
    USER_LIST_FAILED: 'Failed to list users:',
    DEFAULT_USER_LOAD_FAILED: 'Failed to load default user:',
    TOKEN_GENERATION_FAILED: 'Token generation failed: ',
    HOOK_FAILED: 'Hook installation failed for method:',
    TOKEN_PARSER_LOAD_FAILED: 'Failed to load TokenParser:',
    TOKEN_PARSER_NOT_AVAILABLE: 'TokenParser not available',
    TOKEN_PARSE_FAILED: 'Failed to parse token:',
    TOKEN_EXPIRY_CHECK_FAILED: 'Token expiry check failed:',
};

export const INFO = {
    CONFIG_FROM_PARAM: 'Config loaded from parameter',
    CONFIG_FROM_CUSTOM_PATH: 'Config loading from custom path:',
    CONFIG_FROM_DEFAULT_PATH: 'Config loading from default path:',
    CONFIG_LOADED: 'Config loaded successfully',
    USER_CONFIG_SAVED: 'User config saved to:',
    USER_CONFIG_LOADED: 'User config loaded for user ID:',
    DEFAULT_USER_INITIALIZED: 'Default user initialized',
};

export const DEBUG = {
    CONFIG_DEFAULT_NOT_AVAILABLE: 'Default config not available:',
    NO_CONFIG_AVAILABLE: 'No config available',
    SCHEDULE_MAIN_THREAD_SKIPPED: 'Skipping Java.scheduleOnMainThread due to:',
    REGISTER_CLASS_FALLBACK_USED: 'Using fallback registerClass for:',
    TOKEN_PARSER_LOADED: 'TokenParser loaded successfully',
    TOKEN_EMPTY: 'Token is empty or null',
    TOKEN_PARSE_FAILED: 'Token parse failed:',
    TOKEN_EXPIRY_CHECK: 'Token expiry check result:',
    QR_TOKEN_CREATED: 'Fake JWT created for uid=',
    USER_SLOT_FULL: 'No free local user slots',
    PREFERENCE_SAVED: 'User preference saved:',
    PREFERENCE_LOADED: 'User preference loaded:',
    ACCOUNT_ID_RESOLVED: 'Resolved account id:',
};
