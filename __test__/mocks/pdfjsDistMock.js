export const getDocument = () => ({
  promise: Promise.resolve({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({
        items: [{ str: "Sample Text" }],
      }),
    }),
  }),
});

export default {
  getDocument,
};
