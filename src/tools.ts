// `src/tools.ts`

// Экспортируем константу, чтобы ее можно было импортировать в других файлах
export const availableTools = {
  functionDeclarations: [
    {
      name: 'read_file',
      description: 'Reads the entire content of a single file from the workspace.',
      parameters: {
        type: 'OBJECT',
        properties: {
          path: {
            type: 'STRING',
            description: 'The relative path to the file from the workspace root.'
          }
        },
        required: ['path']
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
    }
  ]
};