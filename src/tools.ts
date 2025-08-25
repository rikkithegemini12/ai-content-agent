// `src/tools.ts`

// Экспортируем константу, чтобы ее можно было импортировать в других файлах
export const availableTools = {
  functionDeclarations: [
    {
      name: 'read_file',
      description: 'Reads the entire content of one or more files from the workspace.',
      parameters: {
        type: 'OBJECT',
        properties: {
          paths: {
            type: 'ARRAY',
            description: 'An array of relative paths to the files from the workspace root.',
            items: {
              type: 'STRING'
            }
          }
        },
        required: ['paths']
      }
    },
    {
      name: 'write_file',
      description: 'Writes or overwrites content to a specific file in the workspace.',
      parameters: {
        type: 'OBJECT',
        properties: {
          path: {
            type: 'STRING',
            description: 'The relative path to the file from the workspace root.'
          },
          content: {
            type: 'STRING',
            description: 'The new content to write to the file.'
          }
        },
        required: ['path', 'content']
      }
    },
    {
        name: 'create_file',
        description: 'Creates a new file with specified content. Fails if the file already exists. Creates directories if they do not exist.',
        parameters: {
          type: 'OBJECT',
          properties: {
            path: {
              type: 'STRING',
              description: 'The relative path for the new file.'
            },
            content: {
              type: 'STRING',
              description: 'The initial content for the new file.'
            }
          },
          required: ['path', 'content']
        }
      },
    {
      name: 'run_command',
      description: 'Executes a shell command in the current directory. Use it for tasks like installing dependencies, running tests, or listing files.',
      parameters: {
        type: 'OBJECT',
        properties: {
          command: {
            type: 'STRING',
            description: 'The command to execute (e.g., "npm install", "ls -F").'
          }
        },
        required: ['command']
      }
    },
    {
      name: 'insert_content',
      description: 'Inserts a block of content into a file at a specific line number. Does not overwrite the file, but inserts the content.',
      parameters: {
        type: 'OBJECT',
        properties: {
          path: {
            type: 'STRING',
            description: 'The relative path to the file from the workspace root.'
          },
          line: {
            type: 'NUMBER',
            description: 'The line number to insert the content before. Use 0 to prepend to the file.'
          },
          content: {
            type: 'STRING',
            description: 'The content to insert.'
          }
        },
        required: ['path', 'line', 'content']
      }
    },
    {
      name: 'search_and_replace',
      description: 'Performs one or more search-and-replace operations in a single file.',
      parameters: {
        type: 'OBJECT',
        properties: {
          path: {
            type: 'STRING',
            description: 'The relative path to the file from the workspace root.'
          },
          operations: {
            type: 'ARRAY',
            description: 'An array of search-and-replace operations to perform.',
            items: {
              type: 'OBJECT',
              properties: {
                search: {
                  type: 'STRING',
                  description: 'The text or regex pattern to search for.'
                },
                replace: {
                  type: 'STRING',
                  description: 'The text to replace the search matches with.'
                },
                is_regex: {
                  type: 'BOOLEAN',
                  description: 'Set to true if the search parameter is a regular expression. Defaults to false.'
                }
              },
              required: ['search', 'replace']
            }
          }
        },
        required: ['path', 'operations']
      }
    }
  ]
};